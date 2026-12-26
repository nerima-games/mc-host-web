import { EQUIPMENT_SLOTS, type ItemStack, type PlayerStorage } from '@nerima-games/mc-sim'
import type { DroppedItemSpawn, Enchantment } from '@nerima-games/mx-gameplay'

import { droppedItemComponentsOf, type DroppedItemMetadata } from './dropped-item-metadata'
import { enchantmentsOf } from './enchanted-item-state'

export type DeathDropMetadata = {
  readonly customName?: string
  readonly enchantments?: ReadonlyArray<Enchantment>
}

export type DeathDropSpawn = DroppedItemSpawn & DeathDropMetadata

type CustomNames = ReadonlyMap<string, string>

const metadataForSlot = (key: string, stack: ItemStack, customNames: CustomNames): DeathDropMetadata => {
  const customName = customNames.get(key)
  const enchantments = enchantmentsOf(stack)
  return {
    ...(customName === undefined ? {} : { customName }),
    ...(enchantments.length === 0 ? {} : { enchantments }),
  }
}

export const slotDropFromPlayerStorage = (
  storage: PlayerStorage,
  index: number,
  count: number,
  at: DroppedItemSpawn['at'],
  customNames: CustomNames = new Map(),
): DeathDropSpawn | undefined => {
  const stack = storage.inventory.slots[index]
  if (stack === undefined) return undefined
  const durability = storage.inventoryDurability[index] ?? null
  return {
    item: stack.item,
    count,
    at,
    durability: durability === null ? null : { ...durability },
    ...droppedItemComponentsOf(stack),
    ...metadataForSlot(String(index), stack, customNames),
  }
}

/** Keeps a spawned item's name and enchantments under its entity id, for its pickup and the next save. */
export const recordDroppedItemMetadata = (
  store: Map<string, DroppedItemMetadata>,
  key: string,
  drop: DeathDropSpawn,
): void => {
  store.set(key, {
    ...(drop.customName === undefined ? {} : { customName: drop.customName }),
    ...(drop.enchantments === undefined
      ? {}
      : {
          enchantedItem: {
            item: drop.item,
            durability: drop.durability ?? null,
            enchantments: drop.enchantments,
          },
        }),
  })
}

export const deathDropsFromPlayerStorage = (
  storage: PlayerStorage,
  at: DroppedItemSpawn['at'],
  customNames: CustomNames = new Map(),
): Array<DeathDropSpawn> => {
  const drops: Array<DeathDropSpawn> = []

  storage.inventory.slots.forEach((stack, index) => {
    if (stack === undefined) return
    const drop = slotDropFromPlayerStorage(storage, index, stack.count, at, customNames)
    if (drop !== undefined) drops.push(drop)
  })

  EQUIPMENT_SLOTS.forEach((slot) => {
    const stack = storage.equipment.slots[slot]
    if (stack === null) return
    drops.push({
      item: stack.item,
      count: stack.count,
      at,
      durability: stack.durability === null ? null : { ...stack.durability },
      ...droppedItemComponentsOf(stack),
      ...metadataForSlot(`equipment:${slot}`, stack, customNames),
    })
  })

  return drops
}
