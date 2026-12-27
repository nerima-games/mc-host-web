import type { StoragePort } from '@nerima-games/mc-save'
import { Effect, type Context } from 'effect'

import { adoptUnloadJournal, unloadJournalSessions, type JournalStorage } from '../unload-journal'
import { withClosedWorld, type WorldLocks } from '../world-lock'

export const adoptAvailableJournals = async (
  storage: JournalStorage,
  storageContext: Context.Context<StoragePort>,
  locks: WorldLocks | undefined,
): Promise<void> => {
  try {
    const journals = await Effect.runPromise(unloadJournalSessions(storage))
    for (const sessionId of journals) {
      await withClosedWorld(locks, sessionId, async (worldLockHeld) => {
        try {
          await Effect.runPromise(Effect.provide(adoptUnloadJournal(storage, sessionId, () => worldLockHeld), storageContext))
        } catch (error: unknown) {
          console.warn('[mc-compose] the unload journal could not be adopted', error)
        }
      })
    }
  } catch (error: unknown) {
    console.warn('[mc-compose] unload journals could not be listed', error)
  }
}
