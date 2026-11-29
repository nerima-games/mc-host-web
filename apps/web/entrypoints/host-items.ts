import type { ItemStack } from '@nerima-games/mc-sim'
import { isHoeItem, isIgnitionItem, isPlaceableItem, requestTargetedSoilTill, requestTargetedItemUse, type PlaceableItemType } from '@nerima-games/mx-gameplay'

const EQUIPMENT_ONLY_ITEM_TYPES: readonly ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'] = [
  'iron_helmet',
  'iron_chestplate',
  'iron_leggings',
  'iron_boots',
] as const satisfies ReadonlyArray<ItemStack['item']>

type EquipmentOnlyItemType = (typeof EQUIPMENT_ONLY_ITEM_TYPES)[number]

type GameplayUseItemType = Exclude<ItemStack['item'], EquipmentOnlyItemType>
type LegacyGameplayItemType = Exclude<ItemStack['item'], 'arrow' | 'bow'>
export type GameplayItemType = Parameters<typeof isPlaceableItem>[0]
type GameplayHoeItemType = Parameters<typeof requestTargetedSoilTill>[4]
type GameplayIgnitionItemType = Parameters<typeof requestTargetedItemUse>[4]

export const isGameplayHoeItem = (item: ItemStack['item']): item is GameplayHoeItemType =>
  isHoeItem(item)

export const isGameplayIgnitionItem = (
  item: ItemStack['item'],
): item is GameplayIgnitionItemType => isIgnitionItem(item)

const EQUIPMENT_ONLY_ITEM_NAMES: ReadonlySet<string> = new Set(EQUIPMENT_ONLY_ITEM_TYPES)

export const isGameplayUseItemType = (item: ItemStack['item']): item is GameplayUseItemType =>
  !EQUIPMENT_ONLY_ITEM_NAMES.has(item)

export const isLegacyGameplayItemType = (item: ItemStack['item']): item is LegacyGameplayItemType =>
  item !== 'arrow' && item !== 'bow'

export const isPlaceableGameplayItem = (item: ItemStack['item']): item is PlaceableItemType =>
  isGameplayUseItemType(item) &&
  isLegacyGameplayItemType(item) &&
  isPlaceableItem(item)

