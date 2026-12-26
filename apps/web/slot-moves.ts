import { itemStacksCanMerge, maxStackCountForStack, StackCount } from '@nerima-games/mc-kernel'
import {
  durabilityForItem,
  isEquipmentItemForSlot,
  type InventoryCarriedSlot,
  type ItemStack,
  type PlayerStorage,
  type StorageLocation,
} from '@nerima-games/mc-sim'

import { equipmentMetadataKey } from './item-metadata-store'

type HeldStack = NonNullable<InventoryCarriedSlot>

/** A stack with the custom name the host keeps beside it. */
export type HeldItem = Readonly<{ stack: HeldStack; name: string | undefined }>
export type SlotContent = HeldItem | undefined

export const metadataKeyOf = (location: StorageLocation): string =>
  location._tag === 'Inventory' ? String(location.slotIndex) : equipmentMetadataKey(location.slot)

const plainStack = ({ item, count, components }: ItemStack): ItemStack => ({ item, count, components })

export const contentAt = (
  storage: PlayerStorage,
  customNames: ReadonlyMap<string, string>,
  location: StorageLocation,
): SlotContent => {
  const stack = location._tag === 'Inventory'
    ? storage.inventory.slots[location.slotIndex]
    : storage.equipment.slots[location.slot]
  if (stack == null) return undefined
  const durability = location._tag === 'Inventory'
    ? storage.inventoryDurability[location.slotIndex]
    : storage.equipment.slots[location.slot]?.durability
  return {
    stack: { ...plainStack(stack), ...(durability == null ? {} : { durability }) },
    name: customNames.get(metadataKeyOf(location)),
  }
}

export const withContentAt = (
  storage: PlayerStorage,
  location: StorageLocation,
  content: SlotContent,
): PlayerStorage => {
  const stack = content === undefined ? undefined : plainStack(content.stack)
  const durability = content === undefined
    ? null
    : content.stack.durability ?? durabilityForItem(content.stack.item)
  if (location._tag === 'Equipment') {
    return {
      ...storage,
      equipment: {
        slots: { ...storage.equipment.slots, [location.slot]: stack === undefined ? null : { ...stack, durability } },
      },
    }
  }
  return {
    ...storage,
    inventory: { slots: storage.inventory.slots.map((held, index) => index === location.slotIndex ? stack : held) },
    inventoryDurability: storage.inventoryDurability.map((held, index) => index === location.slotIndex ? durability : held),
  }
}

export const withCount = (content: HeldItem, count: number): SlotContent =>
  count <= 0 ? undefined : { ...content, stack: { ...content.stack, count: StackCount(count) } }

const canMerge = (left: HeldItem, right: HeldItem): boolean =>
  left.name === right.name && left.stack.durability?.current === right.stack.durability?.current
  && itemStacksCanMerge(plainStack(left.stack), plainStack(right.stack))

const slotLimit = (location: StorageLocation, stack: HeldStack): number =>
  location._tag === 'Equipment' && location.slot !== 'offhand' ? 1 : maxStackCountForStack(stack)

const slotTakes = (location: StorageLocation, { stack }: HeldItem): boolean =>
  location._tag === 'Inventory' || isEquipmentItemForSlot(location.slot, {
    ...plainStack(stack),
    count: StackCount(1),
    durability: stack.durability ?? durabilityForItem(stack.item),
  })

const roomFor = (limit: number, slot: SlotContent, incoming: HeldItem): number =>
  slot === undefined
    ? limit
    : canMerge(slot, incoming) ? Math.max(0, limit - slot.stack.count) : 0

/**
 * One click on a slot with `hand` on the cursor, by the rules of Java Edition:
 * left takes or places all, right takes the larger half or places one.
 * Undefined means that the click changes nothing.
 */
export const clickSlot = (
  location: StorageLocation,
  slot: SlotContent,
  hand: SlotContent,
  button: 'left' | 'right',
): Readonly<{ slot: SlotContent; hand: SlotContent }> | undefined => {
  if (hand === undefined) {
    if (slot === undefined) return undefined
    const taken = button === 'left' ? slot.stack.count : Math.ceil(slot.stack.count / 2)
    return { slot: withCount(slot, slot.stack.count - taken), hand: withCount(slot, taken) }
  }
  if (!slotTakes(location, hand)) return undefined
  const limit = slotLimit(location, hand.stack)
  const placed = Math.min(roomFor(limit, slot, hand), button === 'left' ? hand.stack.count : 1)
  if (placed > 0) {
    return {
      slot: withCount(hand, (slot?.stack.count ?? 0) + placed),
      hand: withCount(hand, hand.stack.count - placed),
    }
  }
  return slot === undefined || canMerge(slot, hand) || hand.stack.count > limit
    ? undefined
    : { slot: hand, hand: slot }
}

/**
 * A number key pressed over a slot: the slot and the hotbar slot change places.
 * Undefined means that the slot does not take the hotbar stack, or both are empty.
 */
export const swapWithHotbar = (
  location: StorageLocation,
  slot: SlotContent,
  hotbar: SlotContent,
): Readonly<{ slot: SlotContent; hotbar: SlotContent }> | undefined => {
  if (hotbar === undefined) return slot === undefined ? undefined : { slot: undefined, hotbar: slot }
  if (!slotTakes(location, hotbar)) return undefined
  const limit = slotLimit(location, hotbar.stack)
  if (hotbar.stack.count <= limit) return { slot: hotbar, hotbar: slot }
  return slot === undefined
    ? { slot: withCount(hotbar, limit), hotbar: withCount(hotbar, hotbar.stack.count - limit) }
    : undefined
}

export type QuickMoveStep<Target> = Readonly<{ target: Target; count: number; result: HeldItem }>

/** Where Shift-click sends a stack: matching stacks first, then empty slots, each in the given order. */
export const quickMoveSteps = <Target>(
  moving: HeldItem,
  targets: ReadonlyArray<Readonly<{ target: Target; content: SlotContent }>>,
): ReadonlyArray<QuickMoveStep<Target>> => {
  const limit = maxStackCountForStack(moving.stack)
  const ordered = [
    ...targets.filter(({ content }) => content !== undefined),
    ...targets.filter(({ content }) => content === undefined),
  ]
  const steps: Array<QuickMoveStep<Target>> = []
  let remaining: number = moving.stack.count
  for (const { target, content } of ordered) {
    const count = Math.min(remaining, roomFor(limit, content, moving))
    const result = count <= 0 ? undefined : withCount(moving, (content?.stack.count ?? 0) + count)
    if (result === undefined) continue
    steps.push({ target, count, result })
    remaining -= count
  }
  return steps
}
