import { Data, Effect, type Schema } from 'effect'
import type { YieldableError } from 'effect/Cause'
import { StorageError } from '@nerima-games/mc-save'
import { chunkSnapshotOf } from '@nerima-games/mc-worldgen'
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
  ExperienceOrbVitalsOwnerSnapshotSchema,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_MAPS_OWNER_ID,
  GameplayEntityRosterSchema,
  type GameplayEntityRoster,
} from '@nerima-games/mx-gameplay'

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
    const crops = yield* coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
    const maps = yield* coordinator.snapshot(GAMEPLAY_MAPS_OWNER_ID, MapLedgerSchema)
    return {
      dimension: player.pose.feetPosition.dimension,
      player: poseOfPlayerOwner(player),
      storage: storage.state,
      vitals: vitals.state.vitals,
      entities: entityRostersOf(entities.state),
      crops: crops.state,
      maps: snapshotMapLedger(maps.state),
    }
  })

export type SessionSavePublication<State> = {
  readonly state: State
  readonly chunks: ReadonlyArray<DimensionChunk>
}

export type SessionSaveCoordinator<State = unknown> = {
  /** The consistent cut the next save would publish. Reading it saves nothing. */
  readonly capture: () => Promise<SessionSavePublication<State>>
  readonly retainChunk: (chunk: DimensionChunk) => void
  readonly requestSave: () => Promise<void>
  readonly knownChunkCount: () => number
  readonly retainedChunkCount: () => number
}

export type SessionSaveCoordinatorOptions<State> = {
  readonly initialKnownChunks: Iterable<DimensionChunk>
  readonly onRetainedChunk?: (chunk: DimensionChunk) => void
  readonly snapshotResidents: () => Promise<ReadonlyArray<DimensionChunk>>
  readonly currentGeneration: () => number
  /** Asynchronous so the host can take it under the frame lock instead of mid-frame. */
  readonly snapshotState: () => Promise<State>
  readonly publish: (publication: SessionSavePublication<State>) => Promise<void>
  readonly onPublished?: (generation: number) => void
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

const coordId = ({ dimension, chunk }: DimensionChunk): string =>
  `${dimension}:${String(chunk.coord.cx)},${String(chunk.coord.cz)}`

const dimensionChunkSnapshotOf = ({ dimension, chunk }: DimensionChunk): DimensionChunk => ({
  dimension,
  chunk: chunkSnapshotOf(chunk),
})

export const createSessionSaveCoordinator = <State>(
  options: SessionSaveCoordinatorOptions<State>,
): SessionSaveCoordinator<State> => {
  let knownChunks = new Map(
    [...options.initialKnownChunks].map((chunk) => [coordId(chunk), dimensionChunkSnapshotOf(chunk)]),
  )
  const retainedChunks = new Map<
    string,
    { readonly chunk: DimensionChunk; readonly version: number }
  >()
  let retainedVersion = 0
  let saveRunning = false
  let savePending = false
  let saveWaiters: Array<{ readonly resolve: () => void; readonly reject: (error: unknown) => void }> = []

  const retainChunk = (chunk: DimensionChunk): void => {
    retainedChunks.set(coordId(chunk), {
      chunk: dimensionChunkSnapshotOf(chunk),
      version: ++retainedVersion,
    })
    options.onRetainedChunk?.(chunk)
  }

  const captureSnapshot = async () => {
    type ValidatedSnapshot = {
      readonly retainedCapture: Array<
        [string, { readonly chunk: DimensionChunk; readonly version: number }]
      >
      readonly state: State
      readonly stateGeneration: number
      readonly residents: ReadonlyArray<DimensionChunk>
    }
    const maxSnapshotAttempts = 8
    let validatedSnapshot: ValidatedSnapshot | undefined
    for (let attempt = 0; attempt < maxSnapshotAttempts; attempt += 1) {
      const stateGeneration = options.currentGeneration()
      const retainedGeneration = retainedVersion
      const retainedCapture = [...retainedChunks.entries()]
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

    const merged = new Map<string, DimensionChunk>()
    for (const [key, chunk] of knownChunks) merged.set(key, dimensionChunkSnapshotOf(chunk))
    for (const [key, retained] of retainedCapture) {
      merged.set(key, dimensionChunkSnapshotOf(retained.chunk))
    }
    for (const chunk of residents) merged.set(coordId(chunk), dimensionChunkSnapshotOf(chunk))

    const publication: SessionSavePublication<State> = { state, chunks: [...merged.values()] }
    return { publication, merged, retainedCapture, stateGeneration }
  }

  const publishOnce = async (): Promise<void> => {
    const { publication, merged, retainedCapture, stateGeneration } = await captureSnapshot()
    await options.publish(publication)

    knownChunks = new Map(
      [...merged.entries()].map(([key, chunk]) => [key, dimensionChunkSnapshotOf(chunk)]),
    )
    for (const [key, captured] of retainedCapture) {
      if (retainedChunks.get(key)?.version === captured.version) retainedChunks.delete(key)
    }
    options.onPublished?.(stateGeneration)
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
        } catch (error: unknown) {
          options.onFailure?.(error)
          for (const waiter of batch) waiter.reject(error)
        }
      }
    } finally {
      saveRunning = false
      if (savePending) void drainSaves()
    }
  }

  const requestSave = (): Promise<void> =>
    new Promise((resolve, reject) => {
      saveWaiters.push({ resolve, reject })
      savePending = true
      void drainSaves()
    })

  return {
    capture: async () => (await captureSnapshot()).publication,
    retainChunk,
    requestSave,
    knownChunkCount: () => knownChunks.size,
    retainedChunkCount: () => retainedChunks.size,
  }
}
