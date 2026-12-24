import {
  isDroppedItemBehaviour,
  type DroppedItemSpawn,
  type EnchantedItem,
} from '@nerima-games/mx-gameplay'
import { itemComponents } from '@nerima-games/mc-kernel'
import type { ItemStack } from '@nerima-games/mc-sim'
import { Equal, Result } from 'effect'

import { persistedItemDropMetadata } from './session-persistence'

export type DroppedItemMetadata = {
  readonly customName?: string
  readonly enchantedItem?: EnchantedItem
}

type ComponentStack = Pick<ItemStack, 'item' | 'components'>

/** A spawn takes `customName` and `enchantments` as its own fields, so they are not part of `itemComponents`. */
const spawnComponentsOf = ({ components }: Pick<ItemStack, 'components'>) => {
  const { customName: _customName, enchantments: _enchantments, ...rest } = components
  return rest
}

/**
 * Nothing for a stack that only has its item's defaults: the dropped item guard
 * needs the `maxDamage` and `damage` keys, and JSON drops them when undefined.
 */
export const droppedItemComponentsOf = (stack: ComponentStack): Pick<DroppedItemSpawn, 'itemComponents'> => {
  const carried = spawnComponentsOf(stack)
  const defaults = spawnComponentsOf({ components: Result.getOrThrow(itemComponents(stack.item, {})) })
  return Equal.equals(carried, defaults) ? {} : { itemComponents: carried }
}

export const withDroppedItemComponents = <Stack extends ComponentStack>(
  stack: Stack,
): Stack & Pick<DroppedItemSpawn, 'itemComponents'> => ({ ...stack, ...droppedItemComponentsOf(stack) })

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
