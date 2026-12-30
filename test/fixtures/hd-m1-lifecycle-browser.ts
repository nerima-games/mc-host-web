import { Context, Effect, Layer, Option, Result, Scope } from 'effect'
import { indexedDbStorageLayer, makeIdbDatabaseName, StorageError, StoragePort, loadWorldIndexEntry, worldIndexKey } from '@nerima-games/mc-save'
import { WorldId } from '@nerima-games/mc-kernel'

import { createHostSavedWorlds } from '../../apps/web/entrypoints/host-saved-worlds'
import { createHostWorldVisit } from '../../apps/web/entrypoints/host-world-visit'
import { openSession, sealSessionJournal } from '../../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../../apps/web/unload-journal'
import { holdWorldLock, withClosedWorld } from '../../apps/web/world-lock'
import { sessionState } from './session-state'

const storageFor = async (database: string) => {
  const scope = Effect.runSync(Scope.make())
  const context = await Effect.runPromise(Effect.provideService(
    Layer.build(indexedDbStorageLayer({ factory: indexedDB, databaseName: makeIdbDatabaseName(database) })), Scope.Scope, scope,
  ))
  return Context.get(context, StoragePort)
}

const start = async (sessionId: string, database: string, target: 'index' | 'transaction'): Promise<void> => {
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
  if (target === 'transaction') {
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>): IDBTransaction {
      const transaction = original.apply(this, args)
      if (args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = original
        transaction.addEventListener('complete', () => localStorage.setItem(`${sessionId}:transaction`, 'complete'))
        transaction.addEventListener('abort', () => localStorage.setItem(`${sessionId}:transaction`, 'abort'))
        const keepOpen = (): void => {
          const request = transaction.objectStore('saves').get('__hd_m1_probe__')
          request.onsuccess = () => {
            if (localStorage.getItem(`${sessionId}:stop`) !== 'true') keepOpen()
          }
        }
        keepOpen()
        localStorage.setItem(`${sessionId}:blocked`, 'true')
      }
      return transaction
    }
  }
  const delayed = { ...storage, commitBatch: (mutations: Parameters<typeof storage.commitBatch>[0]) => {
    if (target !== 'index' || !mutations.some(({ key }) => key === indexKey)) return storage.commitBatch(mutations)
    return Effect.promise(() => {
      localStorage.setItem(`${sessionId}:blocked`, 'true')
      return new Promise<void>(() => {})
    }).pipe(Effect.andThen(storage.commitBatch(mutations)))
  } }
  void Effect.runPromise(adoptUnloadJournal(() => localStorage, sessionId, () => release.held() && !visit.superseded())
    .pipe(Effect.provideService(StoragePort, visit.adoptionStorage(delayed))))
    .catch((error: unknown) => localStorage.setItem(`${sessionId}:failure`, String(error)))
}

export const begin = (sessionId: string, database: string): Promise<void> => start(sessionId, database, 'index')
export const beginTransaction = (sessionId: string, database: string): Promise<void> => start(sessionId, database, 'transaction')

export const isAvailable = (sessionId: string): Promise<boolean> => withClosedWorld(navigator.locks, sessionId, async () => {})

export const inspect = async (sessionId: string, database: string): Promise<{ saved: boolean; indexed: boolean }> => {
  const storage = await storageFor(database)
  const direct = Context.make(StoragePort, storage)
  return {
    saved: Option.isSome(await Effect.runPromise(Effect.provide(openSession(sessionId), direct))),
    indexed: Option.isSome(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId(sessionId)), direct))),
  }
}

export const adoptAndDelete = async (sessionId: string, database: string): Promise<{ saved: boolean; indexed: boolean }> => {
  const storage = await storageFor(database)
  const direct = Context.make(StoragePort, storage)
  const acquired = await withClosedWorld(navigator.locks, sessionId, async (held) => {
    if (!held) throw new StorageError({ operation: 'get', cause: 'lock unavailable' })
    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => localStorage, sessionId, () => true), direct))
    if (Option.isNone(await Effect.runPromise(Effect.provide(openSession(sessionId), direct)))) throw new Error('adopted world is missing')
    if (Option.isNone(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId(sessionId)), direct)))) throw new Error('adopted index is missing')
    await createHostSavedWorlds(direct, () => localStorage).remove(sessionId)
  })
  if (!acquired) throw new Error('world lock unavailable')
  return inspect(sessionId, database)
}
