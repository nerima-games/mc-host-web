import { clickSlot, withCount, type SlotContent } from './slot-moves'

export const clickWorkstationSlot = (
  mode: 'anvil' | 'enchanting', index: 0 | 1, slot: SlotContent, hand: SlotContent, button: 'left' | 'right',
): { slot: SlotContent; hand: SlotContent } | undefined => {
  if (mode === 'enchanting' && index === 1 && hand !== undefined && hand.stack.item !== 'lapis_lazuli') return undefined
  if (mode === 'enchanting' && index === 0 && hand !== undefined) {
    if (slot === undefined) return { slot: withCount(hand, 1), hand: withCount(hand, hand.stack.count - 1) }
    if (hand.stack.count > 1) return undefined
  }
  const next = clickSlot({ _tag: 'Inventory', slotIndex: 0 }, slot, hand, button)
  return mode === 'enchanting' && index === 0 && (next?.slot?.stack.count ?? 0) > 1 ? undefined : next
}
