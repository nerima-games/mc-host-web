import { storedEnchantmentsComponent } from '@nerima-games/mc-kernel'
import {
  AnvilCustomName,
  AnvilEnchantmentId,
  planVanillaAnvil,
  type AnvilItemPayload,
  type CanonicalAnvilItemPayload,
  type ItemStack,
  type PlayerStorage,
} from '@nerima-games/mc-sim'
import { enchantedItemFromAnvilOutput } from '@nerima-games/mc-server/shared'
import type { EnchantedItem } from '@nerima-games/mx-gameplay'
import type { AnvilViewModel } from '@nerima-games/mx-ui'
import { Result } from 'effect'

import { enchantedItemWithLevels } from './enchanted-item-state'
import { storedEnchantmentsOf, withStoredEnchantments } from './stored-enchantments'

export type AnvilBookOperation = {
  readonly book: ItemStack
  readonly bookSlot: number
  /** What the output carries once the book is on it. */
  readonly enchantments: EnchantedItem['enchantments']
  readonly levelCost: number
  readonly output: CanonicalAnvilItemPayload
  /** The storage with the book spent and the output in the item slot. */
  readonly storage: PlayerStorage
}

const anvilEnchantments = (enchantments: ReadonlyArray<{ readonly id: string; readonly level: number }>) =>
  Result.all(enchantments.map(({ id, level }) =>
    Result.map(AnvilEnchantmentId(id), (branded) => ({ id: branded, level }))))

const enchantmentsKey = (enchantments: AnvilItemPayload['enchantments']): string =>
  JSON.stringify(enchantments.map(({ id, level }) => `${id}=${String(level)}`).sort())

/** Puts the first carried book that changes the item in `slotIndex` on it. */
export const planAnvilBook = (
  storage: PlayerStorage,
  slotIndex: number,
  item: { readonly customName: string | null; readonly enchantedItem: EnchantedItem | undefined },
): AnvilBookOperation | undefined => {
  const stack = storage.inventory.slots[slotIndex]
  if (stack === undefined || stack.count !== 1) return undefined
  const isBook = stack.item === 'enchanted_book'
  const left = Result.all({
    enchantments: anvilEnchantments(isBook
      ? storedEnchantmentsOf(stack)
      : item.enchantedItem?.item === stack.item ? item.enchantedItem.enchantments : []),
    customName: item.customName === null ? Result.succeed(null) : AnvilCustomName(item.customName),
  })
  if (Result.isFailure(left)) return undefined
  const { enchantments, customName } = left.success

  for (const [bookSlot, book] of storage.inventory.slots.entries()) {
    if (bookSlot === slotIndex || book?.item !== 'enchanted_book' || book.count !== 1) continue
    const stored = anvilEnchantments(storedEnchantmentsOf(book))
    if (Result.isFailure(stored) || stored.success.length === 0) continue
    const plan = planVanillaAnvil({
      left: {
        item: stack.item,
        durability: storage.inventoryDurability[slotIndex] ?? null,
        enchantments,
        repairCost: 0,
        customName,
      },
      right: {
        payload: { item: book.item, durability: null, enchantments: stored.success, repairCost: 0, customName: null },
        count: 1,
      },
      rename: customName,
      experienceLevels: 0,
    })
    // The plan also accepts a book whose every level the item already has.
    if (!plan.ok || enchantmentsKey(plan.output.enchantments) === enchantmentsKey(enchantments)) continue
    const rawOutput = enchantedItemFromAnvilOutput(plan.output)
    const output = rawOutput === undefined ? undefined : enchantedItemWithLevels(rawOutput)
    if (output === undefined || Result.isFailure(output)) continue
    const component = storedEnchantmentsComponent(Object.fromEntries(
      output.success.enchantments.map(({ id, level }) => [`minecraft:${id}`, level]),
    ))
    if (Result.isFailure(component)) continue
    const slots = storage.inventory.slots.map((slot, index) => {
      if (index === bookSlot) return undefined
      return index === slotIndex && isBook
        ? { ...stack, components: { ...stack.components, storedEnchantments: component.success } }
        : slot
    })
    return {
      book,
      bookSlot,
      enchantments: output.success.enchantments,
      levelCost: plan.levelCost,
      output: plan.output,
      storage: { ...storage, inventory: { slots } },
    }
  }
  return undefined
}

/** The anvil screen, with the enchantments its books hold and the ones a book adds. */
export const withAnvilEnchantments = (
  model: AnvilViewModel,
  selected: ItemStack | undefined,
  operation: AnvilBookOperation | undefined,
): AnvilViewModel => ({
  ...model,
  slots: model.slots.map((slot) => {
    if (slot.empty) return slot
    if (slot.id === 'secondary-input') return withStoredEnchantments(slot, operation?.book)
    if (slot.id === 'primary-input' || operation === undefined) return withStoredEnchantments(slot, selected)
    return operation.output.item === 'enchanted_book'
      ? { ...slot, storedEnchantments: operation.enchantments }
      : { ...slot, enchantments: operation.enchantments }
  }),
})
