import { Data, Effect, type Schema } from 'effect'
import type { YieldableError } from 'effect/Cause'
import { StorageError } from '@nerima-games/mc-save'
import type { Dimension, ReadonlyChunkWithBlockStates } from '@nerima-games/mc-worldgen'
import {
  CropSnapshotSchema,
  MapLedgerSchema,
  snapshotMapLedger,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  type ReplicatedOwnerUnknown,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import {
  DroppedItemOwnerSnapshotSchema,
  ExperienceOrbVitalsOwnerSnapshotSchema,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_MAPS_OWNER_ID,
  GameplayEntityRosterSchema,
  type GameplayEntityRoster,
} from '@nerima-games/mx-gameplay'

import { coordKey, viewArchivedChunk, type ChunkArchive, type ChunkArchiveEntry } from './chunk-archive'
import { rosterOfOwners } from './dropped-item-owner'
import { poseOfPlayerOwner, type OwnerBackedOwnerIds } from './owner-backed-services'
import { SessionIncompatibleError, type DimensionChunk, type SessionState } from './session-persistence'

/** The saved fields whose source of truth is a coordinator owner. */
export type OwnedSessionState = Pick<SessionState, 'dimension' | 'player' | 'storage' | 'vitals' | 'entities' | 'crops' | 'maps'>

/**
 * Read the owner-held part of a save straight from the owners, so a save
 * records what the stages and the host views committed. Entities are split
 * back into the saved per-dimension rosters by `entityRostersOf`.
 */
export const snapshotOwnedSessionState = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>,
  ownerIds: OwnerBackedOwnerIds,
  entityRostersOf: (owner: GameplayEntityRoster) => SessionState['entities'],
): Effect.Effect<OwnedSessionState, Schema.SchemaError | ReplicatedOwnerUnknown> =>
  Effect.gen(function* () {
    const player = (yield* coordinator.snapshot(ownerIds.player, PlayerServiceSnapshotSchema)).state
    const storage = yield* coordinator.snapshot(ownerIds.playerStorage, PlayerStorageSnapshotSchema)
    const vitals = yield* coordinator.snapshot(ownerIds.vitals, ExperienceOrbVitalsOwnerSnapshotSchema)
    const entities = yield* coordinator.snapshot(ownerIds.entities, GameplayEntityRosterSchema)
    const droppedItems = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    const crops = yield* coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
    const maps = yield* coordinator.snapshot(GAMEPLAY_MAPS_OWNER_ID, MapLedgerSchema)
    return {
      dimension: player.pose.feetPosition.dimension,
      player: poseOfPlayerOwner(player),
      storage: storage.state,
      vitals: vitals.state.vitals,
      entities: entityRostersOf(rosterOfOwners(entities.state, droppedItems.state, player.pose.feetPosition.dimension)),
      crops: crops.state,
      maps: snapshotMapLedger(maps.state),
    }
  })

export type SessionSavePublication<State> = {
  readonly state: State
  readonly chunks: ReadonlyArray<DimensionChunk>
}

/** A chunk the store still holds, by reference: the store replaces it rather than writing into it. */
export type ResidentChunk = {
  readonly dimension: Dimension
  readonly chunk: ReadonlyChunkWithBlockStates
}

export type SessionSaveCoordinator<State = unknown> = {
  /** The consistent cut the next save would publish. Reading it saves nothing. */
  readonly capture: () => Promise<SessionSavePublication<State>>
  readonly retainChunk: (chunk: DimensionChunk) => void
  readonly requestSave: () => Promise<void>
  readonly quiesce: () => Promise<void>
  readonly knownChunkCount: () => number
  readonly retainedChunkCount: () => number
}

export type SessionSaveCoordinatorOptions<State> = {
  /** The only copy of every chunk that is not resident; it starts with the saved ones. */
  readonly archive: ChunkArchive
  readonly snapshotResidents: () => Promise<ReadonlyArray<ResidentChunk>>
  readonly currentGeneration: () => number
  /** Asynchronous so the host can take it under the frame lock instead of mid-frame. */
  readonly snapshotState: () => Promise<State>
  /** `captured` is the archive behind `publication.chunks`, marked saved when this resolves. */
  readonly publish: (publication: SessionSavePublication<State>, captured: ReadonlyArray<ChunkArchiveEntry>) => Promise<void>
  readonly onPublished?: (generation: number) => void
  /**
   * Runs once, after the second successful publication; the save after it waits
   * for it. A rejection is logged, not reported as a failed save.
   */
  readonly sweep?: () => Promise<void>
  readonly onFailure?: (error: unknown) => void
}

type SessionSnapshotUnstableErrorFields = {
  readonly attempts: number
}

/** The world kept changing while a save captured it, so no consistent cut was published. */
export type SessionSnapshotUnstableError = YieldableError &
  SessionSnapshotUnstableErrorFields & { readonly _tag: 'SessionSnapshotUnstableError' }

export const SessionSnapshotUnstableError: new (
  fields: SessionSnapshotUnstableErrorFields,
) => SessionSnapshotUnstableError = Data.TaggedError('SessionSnapshotUnstableError')

export const SESSION_SAVE_INCOMPATIBLE_MESSAGE =
  'This world was saved by a newer version. Saving is blocked so it is not overwritten.'
export const SESSION_SAVE_UNSUPPORTED_VERSION_MESSAGE =
  'This world was saved by an older version that can no longer be opened. Saving is blocked so it is not overwritten.'
export const SESSION_SAVE_STORAGE_FAILURE_MESSAGE =
  'The world could not be saved. Your progress since the last save is not stored yet.'
export const SESSION_SAVE_SNAPSHOT_UNSTABLE_MESSAGE =
  'The world kept changing while it was being saved. Your progress since the last save is not stored yet.'
export const SESSION_SAVE_FAILURE_MESSAGE = 'The world could not be saved.'

/**
 * The player-facing message for a rejection passed to `onFailure`. The
 * rejection is `unknown`, so any value outside the classified errors gets the
 * generic message; this is display text, not a substitute for the error.
 */
export const sessionSaveFailureMessage = (error: unknown): string => {
  if (error instanceof SessionIncompatibleError) {
    return error.reason === 'future-version'
      ? SESSION_SAVE_INCOMPATIBLE_MESSAGE
      : SESSION_SAVE_UNSUPPORTED_VERSION_MESSAGE
  }
  if (error instanceof StorageError) return SESSION_SAVE_STORAGE_FAILURE_MESSAGE
  if (error instanceof SessionSnapshotUnstableError) return SESSION_SAVE_SNAPSHOT_UNSTABLE_MESSAGE
  return SESSION_SAVE_FAILURE_MESSAGE
}

const SWEEP_AFTER_PUBLICATIONS = 2

export const createSessionSaveCoordinator = <State>(
  options: SessionSaveCoordinatorOptions<State>,
): SessionSaveCoordinator<State> => {
  const keyOf = ({ archived }: ChunkArchiveEntry): string => coordKey(archived.dimension, archived.coord)
  let knownKeys = new Set(options.archive.capture().filter((entry) => !entry.unsaved).map(keyOf))
  /** Coordinates retained since the publication that last held them, by retain order. */
  const retainedVersions = new Map<string, number>()
  let retainedVersion = 0
  let saveRunning = false
  let savePending = false
  let closing = false
  let resolveQuiescence: (() => void) | undefined
  let quiescence: Promise<void> | undefined
  let pendingSweep = options.sweep
  let publications = 0
  let saveWaiters: Array<{ readonly resolve: () => void; readonly reject: (error: unknown) => void }> = []

  const retainChunk = ({ dimension, chunk }: DimensionChunk): void => {
    options.archive.put(dimension, chunk)
    retainedVersions.set(coordKey(dimension, chunk.coord), ++retainedVersion)
  }

  const captureSnapshot = async () => {
    type ValidatedSnapshot = {
      readonly retainedCapture: Array<[string, number]>
      readonly state: State
      readonly stateGeneration: number
      readonly residents: ReadonlyArray<ResidentChunk>
    }
    const maxSnapshotAttempts = 8
    let validatedSnapshot: ValidatedSnapshot | undefined
    for (let attempt = 0; attempt < maxSnapshotAttempts; attempt += 1) {
      const stateGeneration = options.currentGeneration()
      const retainedGeneration = retainedVersion
      const retainedCapture = [...retainedVersions]
      const state = await options.snapshotState()
      const residents = await options.snapshotResidents()
      if (
        options.currentGeneration() === stateGeneration &&
        retainedVersion === retainedGeneration
      ) {
        validatedSnapshot = { retainedCapture, state, stateGeneration, residents }
        break
      }
    }
    if (!validatedSnapshot) {
      throw new SessionSnapshotUnstableError({ attempts: maxSnapshotAttempts })
    }
    const { retainedCapture, state, stateGeneration, residents } = validatedSnapshot

    // No await from the validation above to the capture below, so no retained
    // chunk can be overwritten by an older resident.
    for (const { dimension, chunk } of residents) options.archive.put(dimension, chunk)
    const entries = options.archive.capture()

    const publication: SessionSavePublication<State> = {
      state,
      chunks: entries.map(({ archived }) => ({
        dimension: archived.dimension,
        chunk: viewArchivedChunk(archived),
      })),
    }
    return { publication, entries, retainedCapture, stateGeneration }
  }

  const publishOnce = async (): Promise<void> => {
    const { publication, entries, retainedCapture, stateGeneration } = await captureSnapshot()
    await options.publish(publication, entries)

    options.archive.markSaved(entries)
    publications += 1
    knownKeys = new Set(entries.map(keyOf))
    for (const [key, version] of retainedCapture) {
      if (retainedVersions.get(key) === version) retainedVersions.delete(key)
    }
    options.onPublished?.(stateGeneration)
  }

  const sweepOnce = async (): Promise<void> => {
    const sweep = pendingSweep
    pendingSweep = undefined
    try {
      await sweep?.()
    } catch (error: unknown) {
      console.warn('[mc-compose] removing unreferenced save records failed', error)
    }
  }

  const drainSaves = async (): Promise<void> => {
    if (saveRunning) return
    saveRunning = true
    try {
      while (savePending) {
        savePending = false
        const batch = saveWaiters
        saveWaiters = []
        try {
          await publishOnce()
          for (const waiter of batch) waiter.resolve()
          if (publications >= SWEEP_AFTER_PUBLICATIONS) await sweepOnce()
        } catch (error: unknown) {
          options.onFailure?.(error)
          for (const waiter of batch) waiter.reject(error)
        }
      }
    } finally {
      saveRunning = false
      if (savePending) void drainSaves()
      else resolveQuiescence?.()
    }
  }

  const requestSave = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (closing) {
        reject(new Error('the session is closing'))
        return
      }
      saveWaiters.push({ resolve, reject })
      savePending = true
      void drainSaves()
    })

  return {
    capture: async () => (await captureSnapshot()).publication,
    retainChunk,
    requestSave,
    quiesce: () => {
      closing = true
      quiescence ??= saveRunning ? new Promise((resolve) => { resolveQuiescence = resolve }) : Promise.resolve()
      return quiescence
    },
    knownChunkCount: () => knownKeys.size,
    retainedChunkCount: () => retainedVersions.size,
  }
}
