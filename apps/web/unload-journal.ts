import { WorldId } from '@nerima-games/mc-kernel'
import { loadWorldIndexEntry, SaveEnvelopeSchema, StorageError, type SaveEnvelope, type StoragePort } from '@nerima-games/mc-save'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'

import {
  adoptSessionChanges,
  decodeSessionJournal,
  sessionHeadKey,
  SessionIncompatibleError,
  type SessionPersistenceError,
} from './session-persistence'
import { namespacedKey } from './storage-namespace'
import { createWorldRecord } from './world-record'

const PREFIX = namespacedKey('unload-journal:')
const JournalSchema = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.String.check(Schema.isMinLength(1)),
  follows: Schema.Array(Schema.NullOr(Schema.String)),
  head: SaveEnvelopeSchema,
  chunks: Schema.Array(Schema.Struct({
    dimension: Schema.Literals(['overworld', 'nether', 'end']),
    envelope: SaveEnvelopeSchema,
  })),
})

export type UnloadJournal = {
  readonly version: 1
  readonly revision: string
  readonly follows: ReadonlyArray<string | null>
  readonly head: SaveEnvelope
  readonly chunks: ReadonlyArray<{ readonly dimension: Dimension; readonly envelope: SaveEnvelope }>
}
export type JournalStorage = () => Storage

export const writeUnloadJournal = (storage: JournalStorage, sessionId: string, journal: UnloadJournal): boolean => {
  try {
    storage().setItem(PREFIX + sessionId, JSON.stringify(journal))
    return true
  } catch {
    return false
  }
}

export const removeUnloadJournal = (storage: JournalStorage, sessionId: string): boolean => {
  try {
    storage().removeItem(PREFIX + sessionId)
    return true
  } catch {
    return false
  }
}

export const removeSupersededJournal = (storage: JournalStorage, sessionId: string, revision: string): void => {
  try {
    const local = storage()
    const raw = local.getItem(PREFIX + sessionId)
    if (raw === null) return
    const decoded = Schema.decodeUnknownResult(JournalSchema)(JSON.parse(raw))
    if (Result.isSuccess(decoded) && !decoded.success.follows.includes(revision)) local.removeItem(PREFIX + sessionId)
  } catch (error: unknown) {
    console.warn('[mc-compose] the old unload journal could not be removed', error)
  }
}

const storageFailure = (cause: unknown): StorageError => new StorageError({ operation: 'get', cause })

export const unloadJournalSessions = (storage: JournalStorage): Effect.Effect<ReadonlyArray<string>, StorageError> =>
  Effect.try({
    try: () => {
      const local = storage()
      const sessions: Array<string> = []
      for (let index = 0; index < local.length; index += 1) {
        const key = local.key(index)
        if (key?.startsWith(PREFIX)) sessions.push(key.slice(PREFIX.length))
      }
      return sessions
    },
    catch: storageFailure,
  })

export const adoptUnloadJournal = (
  storage: JournalStorage,
  sessionId: string,
  worldLockHeld: () => boolean,
): Effect.Effect<void, SessionPersistenceError, StoragePort> => Effect.gen(function* () {
  const raw = yield* Effect.try({ try: () => storage().getItem(PREFIX + sessionId), catch: storageFailure })
  if (raw === null) return
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { parsed = undefined }
  if (typeof parsed === 'object' && parsed !== null && 'version' in parsed
    && typeof parsed.version === 'number' && parsed.version > 1) {
    return yield* Effect.fail(new SessionIncompatibleError({
      reason: 'future-version', key: sessionHeadKey(sessionId), storedVersion: parsed.version, currentVersion: 1,
    }))
  }
  const checked = Schema.decodeUnknownResult(JournalSchema)(parsed)
  if (Result.isFailure(checked)) {
    console.warn('[mc-compose] invalid unload journal')
    if (worldLockHeld() && !removeUnloadJournal(storage, sessionId)) return yield* Effect.fail(storageFailure('could not remove invalid journal'))
    return
  }
  const journal = checked.success
  const decoded = yield* Effect.result(decodeSessionJournal(sessionId, journal.revision, journal))
  if (Result.isFailure(decoded)) {
    if (decoded.failure instanceof SessionIncompatibleError) return yield* Effect.fail(decoded.failure)
    console.warn('[mc-compose] unreadable unload journal', decoded.failure)
    if (worldLockHeld() && !removeUnloadJournal(storage, sessionId)) return yield* Effect.fail(storageFailure('could not remove invalid journal'))
    return
  }
  const outcome = yield* adoptSessionChanges(decoded.success, journal.follows)
  if (outcome === 'damaged') console.warn('[mc-compose] unload journal could not be adopted because the live save is damaged')
  if (outcome === 'adopted' || outcome === 'already-adopted') {
    const record = yield* loadWorldIndexEntry(WorldId(sessionId)).pipe(
      Effect.catchTag('SaveDecodeError', () => Effect.succeed(Option.none())),
    )
    if (Option.isNone(record)) yield* createWorldRecord({ sessionId, metadata: decoded.success.metadata, now: Date.now() })
  }
  if (worldLockHeld() && !removeUnloadJournal(storage, sessionId)) return yield* Effect.fail(storageFailure('could not remove adopted journal'))
})
