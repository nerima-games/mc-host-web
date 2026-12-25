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
