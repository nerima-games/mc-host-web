import { EQUIPMENT_SLOTS, type PlayerStorage } from '@nerima-games/mc-sim'
import type { DroppedItemSpawn, Enchantment, EnchantedItem } from '@nerima-games/mx-gameplay'

import { droppedItemComponentsOf, type DroppedItemMetadata } from './dropped-item-metadata'

export type DeathDropMetadata = {
  readonly customName?: string
  readonly enchantments?: ReadonlyArray<Enchantment>
}

export type DeathDropSpawn = DroppedItemSpawn & DeathDropMetadata

export type PlayerSlotMetadata = {
  readonly customNames: Readonly<Record<string, string>>
  readonly enchantedItems: Readonly<Record<string, EnchantedItem>>
}

const metadataForSlot = (
  key: string,
  item: DroppedItemSpawn['item'],
  metadata: PlayerSlotMetadata | undefined,
): DeathDropMetadata => {
  if (metadata === undefined) return {}
  const customName = metadata.customNames[key]
  const enchantedItem = metadata.enchantedItems[key]
  const enchantments = enchantedItem?.item === item
    ? enchantedItem.enchantments.map((enchantment) => ({ ...enchantment }))
    : undefined
  return {
    ...(customName === undefined ? {} : { customName }),
    ...(enchantments === undefined ? {} : { enchantments }),
  }
}

export const slotDropFromPlayerStorage = (
  storage: PlayerStorage,
  index: number,
  count: number,
  at: DroppedItemSpawn['at'],
  metadata?: PlayerSlotMetadata,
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
    ...metadataForSlot(String(index), stack.item, metadata),
  }
}

/** A spawned item entity carries no name or enchantments, so the host keeps them beside it. */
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
  metadata?: PlayerSlotMetadata,
): Array<DeathDropSpawn> => {
  const drops: Array<DeathDropSpawn> = []

  storage.inventory.slots.forEach((stack, index) => {
    if (stack === undefined) return
    const drop = slotDropFromPlayerStorage(storage, index, stack.count, at, metadata)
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
      ...metadataForSlot(`equipment:${slot}`, stack.item, metadata),
    })
  })

  return drops
}
