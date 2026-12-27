import { Brand, Result } from 'effect'
import {
  EnchantmentLevel,
  SUPPORTED_VANILLA_ENCHANTMENT_IDS,
  type EnchantmentsComponent,
} from '@nerima-games/mc-kernel'
import type { Durability, ItemStack, PlayerStorage } from '@nerima-games/mc-sim'
import {
  snapshotEnchantedItem,
  type EnchantedItem,
  type EnchantmentId,
} from '@nerima-games/mx-gameplay'

type Enchantments = EnchantedItem['enchantments']

type RawLevelEnchantedItem = Omit<EnchantedItem, 'enchantments'> & {
  readonly enchantments: ReadonlyArray<{ readonly id: EnchantmentId; readonly level: number }>
}

/**
 * `@nerima-games/mc-server/shared` still carries the raw enchantment levels of
 * mx-gameplay 0.12.0, so every level is branded before its item enters host state.
 */
export const enchantedItemWithLevels = (
  item: RawLevelEnchantedItem,
): Result.Result<EnchantedItem, Brand.BrandError> =>
  Result.map(
    Result.all(item.enchantments.map(({ id, level }) =>
      Result.map(EnchantmentLevel.result(level), (branded) => ({ id, level: branded })))),
    (enchantments) => ({ item: item.item, durability: item.durability, enchantments }),
  )

/**
 * The enchantments a component names, under the ids the rules and the screens
 * use. The component keys them by resource location, `minecraft:mending`.
 */
export const enchantmentsInComponent = (component: EnchantmentsComponent | undefined): Enchantments => {
  if (component === undefined) return []
  const levels = new Map(Object.entries(component).map(([id, level]) => [id.replace(/^minecraft:/, ''), level]))
  return SUPPORTED_VANILLA_ENCHANTMENT_IDS.flatMap((id) => {
    const level = levels.get(id)
    return level !== undefined && EnchantmentLevel.is(level) && level > 0 ? [{ id, level }] : []
  })
}

export const enchantmentsOf = (stack: Pick<ItemStack, 'components'> | null | undefined): Enchantments =>
  enchantmentsInComponent(stack?.components.enchantments)

export const sameEnchantments = (
  left: Pick<ItemStack, 'components'>,
  right: Pick<ItemStack, 'components'>,
): boolean => JSON.stringify(enchantmentsOf(left)) === JSON.stringify(enchantmentsOf(right))

/** An item without enchantments keeps the default component, so it still merges with a new stack. */
export const withEnchantments = <Stack extends ItemStack>(stack: Stack, enchantments: Enchantments): Stack => ({
  ...stack,
  components: {
    ...stack.components,
    enchantments: enchantments.length === 0
      ? undefined
      : Object.fromEntries(enchantments.map(({ id, level }) => [`minecraft:${id}`, level])),
  },
})

export const withSlotEnchantments = (
  storage: PlayerStorage,
  slotIndex: number,
  enchantments: Enchantments,
): PlayerStorage => ({
  ...storage,
  inventory: {
    slots: storage.inventory.slots.map((stack, slot) =>
      slot === slotIndex && stack !== undefined ? withEnchantments(stack, enchantments) : stack),
  },
})

/** The stack as an enchanted item, or `undefined` when it carries no enchantment. */
export const enchantedItemOf = (
  stack: ItemStack | null | undefined,
  durability: Durability | null | undefined,
): EnchantedItem | undefined => {
  if (stack === null || stack === undefined) return undefined
  const enchantments = enchantmentsOf(stack)
  return enchantments.length === 0
    ? undefined
    : { item: stack.item, durability: durability ?? null, enchantments }
}

/** The stack as the gameplay rules take it; `null` when its enchantments break those rules. */
export const projectEnchantedItem = (
  stack: ItemStack | null | undefined,
  durability: Durability | null | undefined,
): EnchantedItem | null => {
  if (stack === null || stack === undefined) return null
  const projected = snapshotEnchantedItem({
    item: stack.item,
    durability: durability ?? null,
    enchantments: enchantmentsOf(stack),
  })
  return projected.ok ? projected.value : null
}
