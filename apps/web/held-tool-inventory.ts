import { HOTBAR_SIZE, HOTBAR_START, isHotbarIndex } from '@nerima-games/mc-sim'
import type { HeldToolSnapshot } from '@nerima-games/mx-gameplay'

export const projectHeldToolInventory = (
  slots: HeldToolSnapshot['inventorySlots'],
  selectedSlot: number,
): Pick<HeldToolSnapshot, 'inventorySlots' | 'selectedSlot'> => {
  if (slots.length !== HOTBAR_START + HOTBAR_SIZE || !isHotbarIndex(selectedSlot)) {
    throw new RangeError('Invalid host inventory or hotbar selection')
  }
  return { inventorySlots: [...slots.slice(HOTBAR_SIZE), ...slots.slice(0, HOTBAR_SIZE)], selectedSlot }
}
