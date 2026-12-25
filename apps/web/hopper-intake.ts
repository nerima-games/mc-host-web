import { itemStack, StackCount } from '@nerima-games/mc-kernel'
import { maxStackCountForItem, type ContainerSlot } from '@nerima-games/mc-sim'
import type { DroppedItemBehaviour } from '@nerima-games/mx-gameplay'
import { Equal, Result } from 'effect'

import type { DroppedItemMetadata } from './dropped-item-metadata'
import { withEnchantments } from './enchanted-item-state'

type Cell = Readonly<{ x: number; y: number; z: number }>

/** The hopper's bowl starts this far up its cell, and it reaches to the top of the cell above. */
const INTAKE_BOTTOM = 0.6875
const INTAKE_TOP = 2

export const isInHopperIntake = (hopper: Cell, at: Cell): boolean =>
  Math.floor(at.x) === hopper.x && Math.floor(at.z) === hopper.z
  && at.y >= hopper.y + INTAKE_BOTTOM && at.y < hopper.y + INTAKE_TOP

/** Adds as much of `drop` as fits to `slots`; `filled` lists the changed slots and `remaining` is what stays on the ground. */
export const takeDropIntoSlots = (
  slots: ReadonlyArray<ContainerSlot>,
  drop: DroppedItemBehaviour,
  metadata: DroppedItemMetadata,
  nameAt: (slot: number) => string | undefined,
): Readonly<{ slots: ReadonlyArray<ContainerSlot>; filled: ReadonlyArray<number>; remaining: number }> => {
  const maxCount = maxStackCountForItem(drop.item)
  const incoming = (count: number): ContainerSlot => ({
    // `count` is positive and bounded by the item's stack limit.
    ...withEnchantments(
      Result.getOrThrow(itemStack(drop.item, StackCount(count), drop.itemComponents === undefined
        ? {}
        : { components: { ...drop.itemComponents, customName: undefined, enchantments: undefined } })),
      metadata.enchantedItem?.enchantments ?? [],
    ),
    durability: drop.durability,
  })
  const stacksWith = (slot: number, stack: NonNullable<ContainerSlot>): boolean => {
    const { count: _count, ...kind } = stack
    const { count: _incomingCount, ...incomingKind } = incoming(1)!
    return nameAt(slot) === metadata.customName && Equal.equals(kind, incomingKind)
  }

  const next = [...slots]
  const filled: number[] = []
  let remaining = drop.count
  for (const [slot, stack] of slots.entries()) {
    if (remaining === 0) break
    if (stack !== null && (stack.count >= maxCount || !stacksWith(slot, stack))) continue
    const count = Math.min(maxCount, (stack?.count ?? 0) + remaining)
    remaining -= count - (stack?.count ?? 0)
    next[slot] = incoming(count)
    filled.push(slot)
  }
  return { slots: next, filled, remaining }
}
