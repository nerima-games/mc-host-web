import type { HostFishingState } from './host-fishing'
import type { HostQuit } from './host-quit'
import { fishingPhase, type FishingSession } from '@nerima-games/mx-gameplay'
import { createMutableState, type MutableState } from '../mutable-state'
import type { Vehicle } from '@nerima-games/mc-sim'
import { StorageError, StoragePort } from '@nerima-games/mc-save'
import { Cause, Context, Effect, Fiber, Option, Result, Scheduler } from 'effect'
import { peekResidentChunks, sealSessionJournal, sweepSessionRecords, type SessionMetadata, type SessionPosition, type SessionState } from '../session-persistence'
import { restoreArchivedChunk, type ChunkArchive } from '../chunk-archive'
import { createSessionPublisher } from '../session-publisher'
import type { DimensionChunkContext } from '../chunk-streaming'
import { createSessionSaveCoordinator, type SessionSaveCoordinator, type ResidentChunk, type SessionSavePublication, type snapshotOwnedSessionState } from '../session-save-coordinator'
import { exportSessionSnapshot, worldExportFailureMessage } from '../world-export'
import { SCREEN_STRINGS, type UiLanguage } from '@nerima-games/mx-ui'
import type { FrameBoundary } from '../frame-boundary-queue'
import type { PlatformAdapters } from '../platform-adapters'
import { removeSupersededJournal, removeUnloadJournal, writeUnloadJournal, type JournalStorage } from '../unload-journal'

type Workstations = NonNullable<SessionState['workstations']>
type SnapshotContext = {
  readonly seed: number
  readonly owned: () => ReturnType<typeof snapshotOwnedSessionState>
  readonly containerStorage: Effect.Effect<SessionState['containerStorage'], unknown>
  readonly time: Effect.Effect<SessionState['time'], unknown>
  readonly worldSpawn: Effect.Effect<SessionState['worldSpawn'], unknown>
  readonly weather: Effect.Effect<SessionState['weather'], unknown>
  readonly levers: () => SessionState['redstone']['levers']
  readonly redstoneOutputs: Effect.Effect<SessionState['redstone']['outputs'], unknown>
  readonly furnaces: () => SessionState['furnaces']
  readonly portals: () => SessionState['portals']
  readonly villagers: () => SessionState['villagers']['residents']
  readonly trades: Effect.Effect<SessionState['villagers']['trades'], unknown>
  readonly brewing: Effect.Effect<SessionState['brewing'], unknown>
  readonly statusEffects: () => Effect.Effect<SessionState['statusEffects'], unknown>
  readonly wither: () => SessionState['wither']
  readonly fishing: () => { readonly result: string; readonly phase: string; readonly water: { readonly dimension: SessionState['dimension']; readonly position: SessionPosition } | null }
  readonly vehicles: () => ReadonlyArray<Vehicle>
  readonly mountedVehicleId: () => string | undefined
  readonly end: () => SessionState['end']
  readonly statistics: Effect.Effect<NonNullable<SessionState['statistics']>>
  readonly endingSeen: () => boolean
  readonly enchantmentSeed: () => number
  readonly customNames: ReadonlyMap<string, string>
  readonly workstationItems?: () => SessionState['workstationItems']
  readonly deathDropDimension: () => Workstations['deathDropDimension']
  readonly respawn: () => Workstations['respawn']
}

export type HostSessionSave = SessionSaveCoordinator<SessionState> & {
  readonly startJournal: () => void
  readonly writeJournal: () => 'written' | 'failed' | 'reserved' | 'ignored'
  readonly pagehide: () => void
  readonly discardJournal: () => void
}

export const createHostSessionSave = (context: {
  readonly onFailure: (error: unknown) => void
  readonly onProgress?: (chunk: number, total: number) => void
  readonly archive: ChunkArchive
  readonly dimensionContexts: () => ReadonlyArray<DimensionChunkContext>
  readonly currentGeneration: () => number
  readonly savedGeneration: MutableState<number>
  readonly frameBoundary: FrameBoundary<never>
  readonly snapshot: () => SnapshotContext
  readonly sessionId: string
  readonly sessionMetadata: () => SessionMetadata
  readonly storageContext: PlatformAdapters['storageContext']
  readonly runStorage: PlatformAdapters['runStorage']
  /** The live revision the page opened; `undefined` makes the next save write every chunk. */
  readonly baseRevision: string | undefined
  readonly loadedSession: boolean
  readonly journalStorage: JournalStorage
  readonly journalPersistent: boolean
  readonly worldLockHeld: () => boolean
  readonly journalEnabled: () => boolean
  readonly finishFrame: () => void
  readonly quit: Pick<HostQuit, 'progress' | 'saving'>
  /** True when another tab may have saved the world since; no save, even one under way, is then committed. */
  readonly superseded: () => boolean
  /** Runs after every save that succeeds. */
  readonly onPublished?: () => void
  /** Runs once, after the first save of this page succeeds. */
  readonly onFirstPublished?: () => void
}): HostSessionSave => {
  let onFirstPublished = context.onFirstPublished
  let ready = false
  let ended = false
  let pageHidden = false
  let pending = false
  let checkpointAwaitingSave = context.loadedSession && context.baseRevision === undefined
  const follows = new Set<string | null>(context.baseRevision === undefined
    ? context.loadedSession ? [] : [null]
    : [context.baseRevision])
  const storage = Context.get(context.storageContext, StoragePort)
  const publish = createSessionPublisher({
    sessionId: context.sessionId,
    metadata: context.sessionMetadata,
    baseRevision: context.baseRevision,
    storageContext: Context.make(StoragePort, {
      ...storage,
      commitBatch: (mutations) => Effect.suspend(() => context.superseded()
        ? Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'the page gave the world up to other tabs' }))
        : storage.commitBatch(mutations)),
    }),
    runStorage: context.runStorage,
    onProgress: (chunk, total) => {
      context.onProgress?.(chunk, total)
      context.quit.progress(chunk, total)
    },
    // Save and Quit waits on the save, so it takes longer slices; 100 ms stays under the 200 ms long-task limit.
    yieldBudgetMillis: () => context.quit.saving() ? 100 : 2,
  })
  const coordinator = createSessionSaveCoordinator<{ readonly state: SessionState; readonly revision: string }>({
    archive: context.archive,
    snapshotResidents: () => peekHostResidents(context.dimensionContexts()),
    currentGeneration: context.currentGeneration,
    snapshotState: () => Effect.runPromise(context.frameBoundary.outsideFrame(
      Effect.map(snapshotHostSession(context.snapshot()), (state) => {
        const revision = crypto.randomUUID()
        follows.add(revision)
        return { state, revision }
      }).pipe(Effect.provideService(Scheduler.PreventSchedulerYield, true)),
    )),
    publish: async ({ state }, captured) => {
      const revision = await publish(state.state, captured, state.revision)
      checkpointAwaitingSave = false
      follows.clear()
      follows.add(revision)
      if (context.journalPersistent && context.worldLockHeld()) removeSupersededJournal(context.journalStorage, context.sessionId, revision)
    },
    sweep: () => context.runStorage(Effect.provide(sweepSessionRecords(context.sessionId), context.storageContext)),
    onPublished: (generation) => {
      advanceHostSavedGeneration(context.savedGeneration, generation)
      context.onPublished?.()
      onFirstPublished?.()
      onFirstPublished = undefined
    },
    onFailure: (error) => { if (!context.superseded()) context.onFailure(error) },
  })
  const allowed = (): boolean => ready && !ended && !pageHidden && context.journalEnabled() && !context.superseded()
  const write = Effect.suspend(() => {
    if (!allowed()) return Effect.succeed('ignored' as const)
    return Effect.gen(function* () {
      const state = yield* snapshotHostSession(context.snapshot())
      const residents = yield* Effect.forEach(context.dimensionContexts(), (dimension) =>
        Effect.map(peekResidentChunks(dimension.worldgenChunkStore), (chunks) => ({ dimension: dimension.dimension, chunks })))
      for (const { dimension, chunks } of residents) {
        for (const chunk of chunks) context.archive.put(dimension, chunk)
      }
      const revision = crypto.randomUUID()
      const chunks = context.archive.capture().filter((entry) => entry.unsaved && !entry.generated)
        .map(({ archived }) => ({ dimension: archived.dimension, chunk: restoreArchivedChunk(archived) }))
      const sealed = yield* sealSessionJournal({ sessionId: context.sessionId, revision, metadata: context.sessionMetadata(), state, chunks })
      const written = writeUnloadJournal(context.journalStorage, context.sessionId, { version: 1, revision, follows: [...follows], ...sealed })
      if (written) follows.add(revision)
      return written ? 'written' as const : 'failed' as const
    })
  }).pipe(Effect.provideService(Scheduler.PreventSchedulerYield, true))
  const reserve = (): 'reserved' => {
    if (!pending) {
      pending = true
      void Effect.runPromise(context.frameBoundary.outsideFrame(write)).catch((error: unknown) => {
        console.warn('[mc-compose] the unload journal could not be written', error)
      }).finally(() => { pending = false })
    }
    return 'reserved'
  }
  const writeJournal = (): 'written' | 'failed' | 'reserved' | 'ignored' => {
    if (!allowed()) return 'ignored'
    if (checkpointAwaitingSave) return 'failed'
    try {
      context.finishFrame()
      const result = Effect.runSync(context.frameBoundary.outsideFrameIfIdle(write))
      return Option.isSome(result) ? result.value : reserve()
    } catch (error: unknown) {
      if (Cause.isAsyncFiberError(error)) {
        Effect.runFork(Fiber.interrupt(error.fiber))
        return reserve()
      }
      console.warn('[mc-compose] the unload journal could not be written', error)
      return 'failed'
    }
  }
  return {
    ...coordinator,
    requestSave: () => context.superseded()
      ? Promise.reject(new Error('the page gave the world up to other tabs'))
      : coordinator.requestSave(),
    capture: async () => {
      const { state, chunks } = await coordinator.capture()
      return { state: state.state, chunks }
    },
    startJournal: () => { ready = true },
    writeJournal,
    pagehide: () => { try { writeJournal() } finally { pageHidden = true } },
    discardJournal: () => {
      ended = true
      if (context.journalPersistent) removeUnloadJournal(context.journalStorage, context.sessionId)
    },
  }
}

export const snapshotHostSession = (context: SnapshotContext): Effect.Effect<SessionState & { readonly fishing: ReturnType<SnapshotContext['fishing']> }, unknown> => Effect.gen(function* () {
  const deathDropDimension = context.deathDropDimension
  const workstationItems = context.workstationItems?.()
  return {
    seed: context.seed,
    ...yield* context.owned(),
    ...(workstationItems === undefined ? {} : { workstationItems }),
    containerStorage: yield* context.containerStorage,
    time: yield* context.time,
    worldSpawn: yield* context.worldSpawn,
    weather: yield* context.weather,
    redstone: { levers: context.levers(), outputs: yield* context.redstoneOutputs },
    furnaces: context.furnaces(),
    portals: context.portals(),
    villagers: { residents: context.villagers(), trades: yield* context.trades },
    brewing: yield* context.brewing,
    statusEffects: yield* context.statusEffects(),
    wither: context.wither(),
    statistics: yield* context.statistics,
    endingSeen: context.endingSeen(),
    fishing: context.fishing(),
    // An unoccupied vehicle's `occupant` is `undefined` (see
    // vehicleById/boardVehicle call sites), not an absent
    // key — object literals in this codebase set it explicitly rather
    // than omitting it. session-persistence.ts's PersistedVehiclesSchema
    // validates this array as Schema.Unknown, so nothing schema-side ever
    // strips that key the way SessionStateSchema's exact:true optional fields
    // do; an explicit `undefined` reaching mc-save's integrity
    // canonicalizer is a hard encode failure there (see that file's
    // comment on PersistedVehiclesSchema for the same failure mode on a
    // different field). Stripped here, at the one place a Vehicle enters
    // the persisted snapshot, the same way vehicle-motion.ts's own
    // withoutOccupant already represents "no occupant" everywhere else.
    vehicles: context.vehicles().map((vehicle) => {
      if (vehicle.occupant !== undefined) return vehicle
      const { occupant: _occupant, ...withoutOccupant } = vehicle
      return withoutOccupant
    }),
    mountedVehicleId: context.mountedVehicleId() ?? null,
    end: context.end(),
    workstations: {
      enchantmentSeed: context.enchantmentSeed(),
      customNames: Object.fromEntries(context.customNames),
      enchantedItems: {},
      // `SessionStateSchema`'s `deathDropDimension` is `optionalWith(...,
      // { exact: true })`: it requires the key to be OMITTED, not merely
      // `undefined`-valued, or mc-save's integrity checksum rejects the
      // encoded save (a present `undefined` key is not one of canonicalize's
      // supported value kinds). `deathDropDimension` here is `undefined`
      // whenever no death is pending, which is most saves, so this must be
      // conditional rather than a bare shorthand property.
      ...(deathDropDimension() === undefined ? {} : { deathDropDimension: deathDropDimension() }),
      respawn: context.respawn(),
    },
  }
})

export const peekHostResidents = async (contexts: ReadonlyArray<DimensionChunkContext>): Promise<ReadonlyArray<ResidentChunk>> => {
  const residents = await Promise.all(
    contexts.map(async (context) =>
      (await Effect.runPromise(peekResidentChunks(context.worldgenChunkStore))).map(
        (chunk): ResidentChunk => ({ dimension: context.dimension, chunk }),
      ),
    ),
  )
  return residents.flat()
}

export const advanceHostSavedGeneration = (state: MutableState<number>, generation: number): void => {
  state.set(Math.max(state.get(), generation))
}

export const snapshotHostFishing = (context: {
  readonly result: string
  readonly session: FishingSession | undefined
  readonly water: { readonly dimension: SessionState['dimension']; readonly position: SessionPosition } | undefined
  readonly isMultiplayer: boolean
  readonly networkPhase: string
}): ReturnType<SnapshotContext['fishing']> => ({
  result: context.result,
  phase: context.isMultiplayer ? context.networkPhase : context.session === undefined ? 'idle' : fishingPhase(context.session),
  water: context.water ?? null,
})

export type HostSaveState = {
  readonly dirtyGeneration: MutableState<number>
  readonly savedGeneration: MutableState<number>
  readonly debounceTimer: MutableState<number | undefined>
}

export const createHostSaveState = (): HostSaveState => ({
  dirtyGeneration: createMutableState(0),
  savedGeneration: createMutableState(0),
  debounceTimer: createMutableState<number | undefined>(undefined),
})

export const createHostFishingSnapshot = (
  fishing: HostFishingState,
  isMultiplayer: () => boolean,
  networkPhase: () => string,
): (() => ReturnType<typeof snapshotHostFishing>) => () => snapshotHostFishing({
  result: fishing.fishingResult.get(),
  session: fishing.fishingSession.get(),
  water: fishing.fishingWater.get(),
  isMultiplayer: isMultiplayer(),
  networkPhase: networkPhase(),
})

export const createHostDirtyMarker = (): {
  readonly mark: (change?: 'continuous') => void
  readonly install: (next: (change?: 'continuous') => void) => void
} => {
  let current: (change?: 'continuous') => void = () => {}
  return {
    mark: (change) => { current(change) },
    install: (next) => { current = next },
  }
}

/**
 * The in-game export action: the current in-memory world as a file, whether or
 * not the browser storage accepts writes. A second call while one is running
 * joins it. It always resolves; the player learns the outcome from `notify`.
 */
export const createHostWorldExport = (context: {
  readonly capture: () => Promise<SessionSavePublication<SessionState>>
  readonly sessionId: string
  readonly metadata: SessionMetadata
  readonly language: () => UiLanguage
  readonly exportedAt: () => number
  readonly download: (blob: Blob, filename: string) => void
  readonly notify: (message: string) => void
}): (() => Promise<Result.Result<void, string>>) => {
  let inFlight: Promise<Result.Result<void, string>> | undefined
  const run = async (): Promise<Result.Result<void, string>> => {
    context.notify('')
    try {
      const { state, chunks } = await context.capture()
      const { fileName, bytes } = await Effect.runPromise(exportSessionSnapshot(
        { sessionId: context.sessionId, revision: crypto.randomUUID(), metadata: context.metadata, state, chunks },
        { exportedAt: context.exportedAt() },
      ))
      context.download(new Blob([bytes.slice()], { type: 'application/zip' }), fileName)
      context.notify(SCREEN_STRINGS['toast.exported'][context.language()].replace('{file}', () => fileName))
      return Result.succeed(undefined)
    } catch (error: unknown) {
      console.error('[mc-compose] world export failed', error)
      const reason = worldExportFailureMessage(error, context.language())
      context.notify(reason)
      return Result.fail(reason)
    }
  }
  return () => {
    inFlight ??= run().finally(() => { inFlight = undefined })
    return inFlight
  }
}

/** One status line appended to `parent`; an empty message hides it. */
export const createWorldExportNotice = (
  document: Pick<Document, 'createElement'>,
  parent: { readonly appendChild: (child: HTMLElement) => unknown },
): ((message: string) => void) => {
  const line = document.createElement('div')
  line.setAttribute('role', 'status')
  line.setAttribute('data-world-export', '')
  line.hidden = true
  parent.appendChild(line)
  return (message) => {
    line.textContent = message
    line.hidden = message === ''
  }
}

/**
 * Calls `clear` whenever the save indicator moves to another save state, so an
 * export notice never outlives the failure it was written under. Setting the
 * same state again is not a change and keeps the notice.
 */
export const clearOnSaveStateChange = (container: Node, clear: () => void): (() => void) => {
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.target instanceof Element
      && record.oldValue !== record.target.getAttribute('data-screen-state'))) clear()
  })
  observer.observe(container, { attributes: true, attributeFilter: ['data-screen-state'], attributeOldValue: true, subtree: true })
  return () => observer.disconnect()
}
