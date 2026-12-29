import type { ItemStack } from '@nerima-games/mc-sim'
import { Effect } from 'effect'

import type { OwnerBackedInventory, UpdatePlayerStorage } from '../owner-backed-services'

export const createPlayerStorageUpdate = (
  inventory: Pick<OwnerBackedInventory, 'storageSnapshot' | 'restoreStorage'>,
): UpdatePlayerStorage => (change) => Effect.runSync(Effect.result(Effect.flatMap(
  inventory.storageSnapshot,
  (storage) => inventory.restoreStorage(change(storage)),
)))

export const createPlayerSlotStack = (
  inventory: Pick<OwnerBackedInventory, 'storageSnapshot'>,
) => (slot: number): ItemStack | undefined => Effect.runSync(inventory.storageSnapshot).inventory.slots[slot]
