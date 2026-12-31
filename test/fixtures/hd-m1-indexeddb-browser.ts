import { indexedDbStorageLayer, makeIdbDatabaseName } from '@nerima-games/mc-save'
import { Effect } from 'effect'

import { saveSession } from '../../apps/web/session-persistence'
import { holdWorldLock } from '../../apps/web/world-lock'
import { sessionState } from './session-state'

export const observeWriteAndRelease = async (): Promise<string[]> => {
  const events: string[] = []
  const original = IDBDatabase.prototype.transaction
  IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>): IDBTransaction {
    const transaction = original.apply(this, args)
    if (args[1] === 'readwrite') transaction.addEventListener('complete', () => { events.push('transaction-complete') })
    return transaction
  }
  try {
    const sessionId = crypto.randomUUID()
    const release = await holdWorldLock(navigator.locks, sessionId)
    if (release === undefined || !release.held()) throw new Error('world lock was not acquired')
    const layer = indexedDbStorageLayer({ factory: indexedDB, databaseName: makeIdbDatabaseName(`hd-m1-${sessionId}`) })
    const writing = Effect.runPromise(saveSession({
      sessionId, revision: 'r1', metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
      state: sessionState(1), chunks: [],
    }).pipe(Effect.provide(layer)))
    const next = holdWorldLock(navigator.locks, sessionId).then((lock) => {
      if (lock === undefined || !lock.held()) throw new Error('next lock was not acquired')
      events.push('next-lock')
      lock()
    })
    await writing
    events.push('write-resolved')
    release()
    events.push('release-requested')
    await next
    return events
  } finally {
    IDBDatabase.prototype.transaction = original
  }
}
