import { Effect } from 'effect'

import type { OwnerBackedInventory, UpdatePlayerStorage } from '../owner-backed-services'

export const createPlayerStorageUpdate = (
  inventory: Pick<OwnerBackedInventory, 'storageSnapshot' | 'restoreStorage'>,
): UpdatePlayerStorage => (change) => Effect.runSync(Effect.result(Effect.flatMap(
  inventory.storageSnapshot,
  (storage) => inventory.restoreStorage(change(storage)),
)))

export const createPlayerSlotCount = (
  inventory: Pick<OwnerBackedInventory, 'storageSnapshot'>,
) => (slot: number): number => Effect.runSync(inventory.storageSnapshot).inventory.slots[slot]?.count ?? 0
