import type { HostFishingState } from './host-fishing'
import { fishingPhase, type FishingSession } from '@nerima-games/mx-gameplay'
import { createMutableState, type MutableState } from '../mutable-state'
import type { Vehicle } from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import { BlockAxis, LocalAxis } from '@nerima-games/mc-kernel'
import { getBlockAt } from '@nerima-games/mc-worldgen'
import { saveSession, snapshotResidentChunks, type DimensionChunk, type SessionMetadata, type SessionPosition, type SessionState } from '../session-persistence'
import type { DimensionChunkContext } from '../chunk-streaming'
import { createSessionSaveCoordinator, type SessionSaveCoordinator, type snapshotOwnedSessionState } from '../session-save-coordinator'
import type { FrameBoundary } from '../frame-boundary-queue'
import type { PlatformAdapters } from '../platform-adapters'

type Workstations = NonNullable<SessionState['workstations']>
type SnapshotContext = {
  readonly seed: number
  readonly owned: () => ReturnType<typeof snapshotOwnedSessionState>
  readonly containerStorage: Effect.Effect<SessionState['containerStorage'], unknown>
  readonly time: Effect.Effect<SessionState['time'], unknown>
  readonly weather: Effect.Effect<SessionState['weather'], unknown>
  readonly levers: () => SessionState['redstone']['levers']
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
  readonly enchantmentSeed: () => number
  readonly customNames: ReadonlyMap<string, string>
  readonly enchantedItems: ReadonlyMap<string, unknown>
  readonly deathDropDimension: () => Workstations['deathDropDimension']
  readonly respawn: () => Workstations['respawn']
}

export const createHostSessionSave = (context: {
  readonly onFailure: (error: unknown) => void
  readonly initialKnownChunks: Iterable<DimensionChunk>
  readonly dimensionContexts: () => ReadonlyArray<DimensionChunkContext>
  readonly currentGeneration: () => number
  readonly savedGeneration: MutableState<number>
  readonly frameBoundary: FrameBoundary<never>
  readonly snapshot: () => SnapshotContext
  readonly sessionId: string
  readonly sessionMetadata: SessionMetadata
  readonly storageContext: PlatformAdapters['storageContext']
  readonly runStorage: PlatformAdapters['runStorage']
}): SessionSaveCoordinator => createSessionSaveCoordinator<SessionState>({
  initialKnownChunks: context.initialKnownChunks,
  snapshotResidents: () => snapshotHostResidents(context.dimensionContexts()),
  currentGeneration: context.currentGeneration,
  snapshotState: () => Effect.runPromise(context.frameBoundary.outsideFrame(snapshotHostSession(context.snapshot()))),
  publish: ({ state, chunks }) => context.runStorage(Effect.provide(saveSession({
    sessionId: context.sessionId,
    revision: crypto.randomUUID(),
    metadata: context.sessionMetadata,
    state,
    chunks,
  }), context.storageContext)).then(() => undefined),
  onPublished: (generation) => advanceHostSavedGeneration(context.savedGeneration, generation),
  onFailure: context.onFailure,
})

export const snapshotHostSession = (context: SnapshotContext): Effect.Effect<SessionState & { readonly fishing: ReturnType<SnapshotContext['fishing']> }, unknown> => Effect.gen(function* () {
  const deathDropDimension = context.deathDropDimension
  return {
    seed: context.seed,
    ...yield* context.owned(),
    containerStorage: yield* context.containerStorage,
    time: yield* context.time,
    weather: yield* context.weather,
    redstone: { levers: context.levers() },
    furnaces: context.furnaces(),
    portals: context.portals(),
    villagers: { residents: context.villagers(), trades: yield* context.trades },
    brewing: yield* context.brewing,
    statusEffects: yield* context.statusEffects(),
    wither: context.wither(),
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
      enchantedItems: Object.fromEntries(
        [...context.enchantedItems].map(([slot, item]) => [slot, JSON.stringify(item)]),
      ),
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

export const snapshotHostResidents = async (contexts: ReadonlyArray<DimensionChunkContext>): Promise<ReadonlyArray<DimensionChunk>> => {
  const residents = await Promise.all(
    contexts.map(async (context) =>
      (await Effect.runPromise(snapshotResidentChunks(context.worldgenChunkStore))).map(
        (chunk): DimensionChunk => ({ dimension: context.dimension, chunk }),
      ),
    ),
  )
  const all = residents.flat()
  const probes = all.filter(({ dimension, chunk }) => dimension === 'end' && chunk.coord.cx >= -1 && chunk.coord.cx <= 0 && chunk.coord.cz >= -1 && chunk.coord.cz <= 0)
    .map(({ chunk }) => {
      const x = LocalAxis(chunk.coord.cx === -1 ? 15 : 0)
      const z = LocalAxis(chunk.coord.cz === -1 ? 15 : 0)
      return { coord: chunk.coord, block64: getBlockAt(chunk, x, BlockAxis(64), z), block65: getBlockAt(chunk, x, BlockAxis(65), z) }
    })
  if (probes.length > 0) console.log('[end-diag]', JSON.stringify({ event: 'save-residents', probes }))
  return all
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
  readonly mark: () => void
  readonly install: (next: () => void) => void
} => {
  let current = (): void => {}
  return {
    mark: () => { current() },
    install: (next) => { current = next },
  }
}
