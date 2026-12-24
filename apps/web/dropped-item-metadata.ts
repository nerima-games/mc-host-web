import {
  isDroppedItemBehaviour,
  type DroppedItemSpawn,
  type EnchantedItem,
} from '@nerima-games/mx-gameplay'
import type { ItemStack } from '@nerima-games/mc-sim'

import { persistedItemDropMetadata } from './session-persistence'

export type DroppedItemMetadata = {
  readonly customName?: string
  readonly enchantedItem?: EnchantedItem
}

/** A spawn takes `customName` and `enchantments` as its own fields, so they are not part of `itemComponents`. */
export const droppedItemComponentsOf = (
  { components }: Pick<ItemStack, 'components'>,
): Required<Pick<DroppedItemSpawn, 'itemComponents'>> => {
  const { customName: _customName, enchantments: _enchantments, ...itemComponents } = components
  return { itemComponents }
}

export const withDroppedItemComponents = <Stack extends Pick<ItemStack, 'components'>>(
  stack: Stack,
): Stack & Required<Pick<DroppedItemSpawn, 'itemComponents'>> => ({ ...stack, ...droppedItemComponentsOf(stack) })

export const droppedItemMetadataFromBehaviour = (behaviour: unknown): DroppedItemMetadata => {
  if (!isDroppedItemBehaviour(behaviour)) return {}
  const metadata = persistedItemDropMetadata(behaviour)
  return {
    ...(metadata.customName === undefined ? {} : { customName: metadata.customName }),
    ...(metadata.enchantments === undefined
      ? {}
      : {
          enchantedItem: {
            item: behaviour.item,
            durability: behaviour.durability,
            enchantments: metadata.enchantments,
          },
        }),
  }
}
