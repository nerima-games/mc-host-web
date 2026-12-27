import { EQUIPMENT_SLOTS, type ItemStack } from '@nerima-games/mc-sim'
import { decodeEnchantedItemSnapshot } from '@nerima-games/mx-gameplay'

import { withEnchantments } from './enchanted-item-state'
import { containerMetadataKey, equipmentMetadataKey } from './item-metadata-store'
import type { SessionState } from './session-persistence'

/**
 * Saves written before enchantments were part of a stack keep them in
 * `workstations.enchantedItems`, by inventory, equipment and container slot.
 * This moves each one onto the stack it names and leaves that record empty. An
 * entry for an item the slot no longer holds is dropped, as it was before.
 */
export const withLegacyEnchantedItems = (state: SessionState): SessionState => {
  const { storage, containerStorage, workstations } = state
  if (workstations === undefined || Object.keys(workstations.enchantedItems).length === 0) return state

  const enchanted = <Stack extends ItemStack>(key: string, stack: Stack): Stack => {
    const encoded = workstations.enchantedItems[key]
    if (encoded === undefined) return stack
    const saved = decodeEnchantedItemSnapshot(encoded)
    return saved.ok && saved.value.item === stack.item && saved.value.enchantments.length > 0
      ? withEnchantments(stack, saved.value.enchantments)
      : stack
  }
  const equipmentSlots = { ...storage.equipment.slots }
  for (const slot of EQUIPMENT_SLOTS) {
    const stack = equipmentSlots[slot]
    if (stack !== null) equipmentSlots[slot] = enchanted(equipmentMetadataKey(slot), stack)
  }
  return {
    ...state,
    storage: {
      ...storage,
      inventory: {
        ...storage.inventory,
        slots: storage.inventory.slots.map((stack, slot) => stack === undefined ? undefined : enchanted(String(slot), stack)),
      },
      equipment: { ...storage.equipment, slots: equipmentSlots },
    },
    containerStorage: {
      ...containerStorage,
      containers: containerStorage.containers.map((container) => ({
        ...container,
        slots: container.slots.map((stack, slot) =>
          stack === null ? null : enchanted(containerMetadataKey(container.id, slot), stack)),
      })),
    },
    workstations: { ...workstations, enchantedItems: {} },
  }
}
