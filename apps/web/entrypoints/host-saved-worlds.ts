import type { StoragePort, WorldIndexEntry } from '@nerima-games/mc-save'
import { Effect, type Context, type Option } from 'effect'

import { deleteSession, storedSessionBytes } from '../session-persistence'
import { exportSession, type WorldExport } from '../world-export'
import { listWorldRecords, removeWorldRecord } from '../world-record'

export type HostSavedWorlds = {
  /** Empty when the records cannot be read: a world then only loses its place in the order and its recovery mark. */
  readonly records: () => Promise<ReadonlyMap<string, WorldIndexEntry>>
  readonly remove: (sessionId: string) => Promise<void>
  readonly bytes: () => Promise<number>
  readonly exportFile: (sessionId: string) => Promise<Option.Option<WorldExport>>
}

export const createHostSavedWorlds = (storageContext: Context.Context<StoragePort>): HostSavedWorlds => ({
  records: () => Effect.runPromise(Effect.provide(listWorldRecords().pipe(Effect.catch((error) =>
    Effect.sync(() => {
      console.error('[mc-compose] world records could not be read', error)
      return new Map<string, WorldIndexEntry>()
    }))), storageContext)),
  remove: (sessionId) => Effect.runPromise(Effect.provide(
    deleteSession(sessionId).pipe(Effect.andThen(removeWorldRecord(sessionId))),
    storageContext,
  )),
  bytes: () => Effect.runPromise(Effect.provide(storedSessionBytes(), storageContext)),
  exportFile: (sessionId) => Effect.runPromise(Effect.provide(
    exportSession(sessionId, { exportedAt: Date.now() }),
    storageContext,
  )),
})
