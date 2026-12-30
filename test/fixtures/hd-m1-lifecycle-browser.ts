import { Context, Effect, Option, Result } from 'effect'
import { indexedDbStorageLayer, makeIdbDatabaseName, StorageError, StoragePort, loadWorldIndexEntry, worldIndexKey } from '@nerima-games/mc-save'
import { WorldId } from '@nerima-games/mc-kernel'

import { createHostSavedWorlds } from '../../apps/web/entrypoints/host-saved-worlds'
import { createHostWorldVisit } from '../../apps/web/entrypoints/host-world-visit'
import { openSession, sealSessionJournal } from '../../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../../apps/web/unload-journal'
import { holdWorldLock, withClosedWorld } from '../../apps/web/world-lock'
import { sessionState } from './session-state'

const storageFor = (database: string) => Effect.runPromise(Effect.provide(StoragePort,
  indexedDbStorageLayer({ factory: indexedDB, databaseName: makeIdbDatabaseName(database) })))

export const begin = async (sessionId: string, database: string): Promise<void> => {
  const storage = await storageFor(database)
  const release = await holdWorldLock(navigator.locks, sessionId)
  if (release === undefined || !release.held()) throw new Error('world lock unavailable')
  window.addEventListener('pagehide', (event) => localStorage.setItem(`${sessionId}:hide`, String(event.persisted)))
  window.addEventListener('pageshow', (event) => localStorage.setItem(`${sessionId}:show`, String(event.persisted)))
  const visit = createHostWorldVisit({ window, sessionId, releaseWorld: release })
  const sealed = Effect.runSync(sealSessionJournal({ sessionId, revision: 'journal',
    metadata: { name: 'World', mode: 'survival', difficulty: 'normal' }, state: sessionState(2), chunks: [] }))
  if (!writeUnloadJournal(() => localStorage, sessionId, { version: 1, revision: 'journal', follows: [null], ...sealed })) {
    throw new Error('journal could not be written')
  }
  const indexKey = Result.getOrThrow(worldIndexKey(WorldId(sessionId)))
  const delayed = { ...storage, commitBatch: (mutations: Parameters<typeof storage.commitBatch>[0]) => {
    if (!mutations.some(({ key }) => key === indexKey)) return storage.commitBatch(mutations)
    return Effect.promise(() => {
      localStorage.setItem(`${sessionId}:blocked`, 'true')
      return new Promise<void>(() => {})
    }).pipe(Effect.andThen(storage.commitBatch(mutations)))
  } }
  void Effect.runPromise(adoptUnloadJournal(() => localStorage, sessionId, () => release.held() && !visit.superseded())
    .pipe(Effect.provideService(StoragePort, visit.adoptionStorage(delayed))))
    .catch((error: unknown) => localStorage.setItem(`${sessionId}:failure`, String(error)))
}

export const isAvailable = (sessionId: string): Promise<boolean> => withClosedWorld(navigator.locks, sessionId, async () => {})

export const adoptAndDelete = async (sessionId: string, database: string): Promise<{ saved: boolean; indexed: boolean }> => {
  const storage = await storageFor(database)
  const direct = Context.make(StoragePort, storage)
  const acquired = await withClosedWorld(navigator.locks, sessionId, async (held) => {
    if (!held) throw new StorageError({ operation: 'get', cause: 'lock unavailable' })
    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => localStorage, sessionId, () => true), direct))
    await createHostSavedWorlds(direct, () => localStorage).remove(sessionId)
  })
  if (!acquired) throw new Error('world lock unavailable')
  return {
    saved: Option.isSome(await Effect.runPromise(Effect.provide(openSession(sessionId), direct))),
    indexed: Option.isSome(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId(sessionId)), direct))),
  }
}
