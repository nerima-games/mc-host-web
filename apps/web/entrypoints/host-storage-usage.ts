import type { WorldListStorage } from '@nerima-games/mx-ui'

import { screenIndex } from '../work-screen-models'

/** `undefined` when the browser does not tell: outside a secure context, or before Safari 17. */
export const readStorageUsage = async (
  manager: Partial<Pick<StorageManager, 'estimate' | 'persisted'>> | undefined,
  worldBytes: () => Promise<number>,
): Promise<WorldListStorage | undefined> => {
  if (manager?.estimate === undefined || manager.persisted === undefined) return undefined
  try {
    const [{ usage, quota }, persistenceGranted, ownBytes] = await Promise.all([
      manager.estimate(), manager.persisted(), worldBytes(),
    ])
    if (usage === undefined || quota === undefined) return undefined
    return {
      used: screenIndex(usage),
      total: screenIndex(quota),
      worldBytes: screenIndex(ownBytes),
      persistenceGranted,
    }
  } catch (error: unknown) {
    console.error('[mc-compose] the storage usage could not be read', error)
    return undefined
  }
}

/** Firefox asks the player, who may leave the question open. */
export const PERSISTENCE_ANSWER_LIMIT_MS = 10_000

/** Never rejects: a refused, failed or unanswered request leaves saving as it was. */
export const requestPersistentStorage = async (
  manager: Partial<Pick<StorageManager, 'persist'>> | undefined,
): Promise<void> => {
  if (manager?.persist === undefined) return
  try {
    await Promise.race([
      manager.persist(),
      new Promise<void>((resolve) => { setTimeout(resolve, PERSISTENCE_ANSWER_LIMIT_MS) }),
    ])
  } catch (error: unknown) {
    console.error('[mc-compose] persistent storage could not be requested', error)
  }
}
