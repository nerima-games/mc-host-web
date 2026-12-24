import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'
import { EnchantmentLevel, PositionAxis, position, type ItemType } from '@nerima-games/mc-kernel'

import {
  emptyPlayerStorage,
  equipmentItem,
  itemStack,
  type PlayerStorage,
} from '@nerima-games/mc-sim'

import { droppedItemComponentsOf } from '../apps/web/dropped-item-metadata'
import { deathDropsFromPlayerStorage } from '../apps/web/player-death'
import { mendingBook, STORED_MENDING } from './fixtures/enchanted-book'

// Fixture literals are in-range stack counts, valid durabilities and finite coordinates.
const stackOf = (item: ItemType, count: number) => Result.getOrThrow(itemStack(item, count))
const equipmentItemOf = (...args: Parameters<typeof equipmentItem>) =>
  Result.getOrThrow(equipmentItem(...args))
const positionOf = (x: number, y: number, z: number) =>
  position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

describe('deathDropsFromPlayerStorage', () => {
  it('converts all inventory and equipped items into drops with durability preserved', () => {
    const empty = emptyPlayerStorage()
    const inventorySlots = [...empty.inventory.slots]
    inventorySlots[0] = stackOf('stone', 12)
    inventorySlots[7] = stackOf('diamond_pickaxe', 1)

    const storage: PlayerStorage = {
      inventory: { slots: inventorySlots },
      inventoryDurability: empty.inventoryDurability.map((_, index) =>
        index === 7 ? { current: 733, max: 1561 } : null
      ),
      equipment: {
        slots: {
          head: equipmentItemOf(stackOf('iron_helmet', 1), { current: 120, max: 165 }),
          chest: equipmentItemOf(stackOf('iron_chestplate', 1), { current: 201, max: 240 }),
          legs: equipmentItemOf(stackOf('iron_leggings', 1), { current: 180, max: 225 }),
          feet: equipmentItemOf(stackOf('iron_boots', 1), { current: 99, max: 195 }),
          offhand: equipmentItemOf(stackOf('iron_sword', 1), { current: 140, max: 250 }),
        },
      },
    }
    const at = positionOf(4.5, 65, -2.25)

    const drops = deathDropsFromPlayerStorage(storage, at)

    expect(drops).toStrictEqual([
      { item: 'stone', count: 12, at, durability: null, ...droppedItemComponentsOf(stackOf('stone', 1)) },
      { item: 'diamond_pickaxe', count: 1, at, durability: { current: 733, max: 1561 }, ...droppedItemComponentsOf(stackOf('diamond_pickaxe', 1)) },
      { item: 'iron_helmet', count: 1, at, durability: { current: 120, max: 165 }, ...droppedItemComponentsOf(stackOf('iron_helmet', 1)) },
      { item: 'iron_chestplate', count: 1, at, durability: { current: 201, max: 240 }, ...droppedItemComponentsOf(stackOf('iron_chestplate', 1)) },
      { item: 'iron_leggings', count: 1, at, durability: { current: 180, max: 225 }, ...droppedItemComponentsOf(stackOf('iron_leggings', 1)) },
      { item: 'iron_boots', count: 1, at, durability: { current: 99, max: 195 }, ...droppedItemComponentsOf(stackOf('iron_boots', 1)) },
      { item: 'iron_sword', count: 1, at, durability: { current: 140, max: 250 }, ...droppedItemComponentsOf(stackOf('iron_sword', 1)) },
    ])
    expect(storage.inventoryDurability[7]).toStrictEqual({ current: 733, max: 1561 })
  })

  it('keeps the effect of a book that only its item components carry', () => {
    const empty = emptyPlayerStorage()
    const inventorySlots = [...empty.inventory.slots]
    inventorySlots[0] = mendingBook()
    const storage: PlayerStorage = {
      ...empty,
      inventory: { slots: inventorySlots },
      // Equipment holds only damageable items, so the equipped stack is a sword with the book's components.
      equipment: {
        slots: {
          ...empty.equipment.slots,
          offhand: equipmentItemOf(
            { ...stackOf('iron_sword', 1), components: mendingBook().components },
            { current: 140, max: 250 },
          ),
        },
      },
    }

    const drops = deathDropsFromPlayerStorage(storage, positionOf(0, 64, 0))

    // The stack's own component object, whose prototype differs from the constant's.
    const carried = mendingBook().components.storedEnchantments
    expect(carried).toEqual(STORED_MENDING)
    expect(drops.map((drop) => drop.itemComponents?.storedEnchantments)).toStrictEqual([carried, carried])
  })

  it('adds no item components to a stack that only has its defaults', () => {
    const empty = emptyPlayerStorage()
    const inventorySlots = [...empty.inventory.slots]
    inventorySlots[0] = stackOf('potato', 2)

    const drops = deathDropsFromPlayerStorage({ ...empty, inventory: { slots: inventorySlots } }, positionOf(0, 64, 0))

    expect(drops).toHaveLength(1)
    expect(drops[0]).not.toHaveProperty('itemComponents')
  })

  it('ignores empty inventory and equipment slots', () => {
    expect(deathDropsFromPlayerStorage(emptyPlayerStorage(), positionOf(0, 64, 0)))
      .toStrictEqual([])
  })

  it('associates inventory and equipment metadata with their death drops', () => {
    const empty = emptyPlayerStorage()
    const inventorySlots = [...empty.inventory.slots]
    inventorySlots[3] = stackOf('diamond_pickaxe', 1)
    const storage: PlayerStorage = {
      ...empty,
      inventory: { slots: inventorySlots },
      inventoryDurability: empty.inventoryDurability.map((value, index) =>
        index === 3 ? { current: 1500, max: 1561 } : value
      ),
      equipment: {
        slots: {
          ...empty.equipment.slots,
          head: equipmentItemOf(stackOf('iron_helmet', 1), { current: 150, max: 165 }),
        },
      },
    }

    expect(deathDropsFromPlayerStorage(storage, positionOf(0, 64, 0), {
      customNames: { '3': 'Fortune Miner', 'equipment:head': 'Deep Guard' },
      enchantedItems: {
        '3': {
          item: 'diamond_pickaxe',
          durability: { current: 1500, max: 1561 },
          enchantments: [{ id: 'fortune', level: EnchantmentLevel(3) }],
        },
        'equipment:head': {
          item: 'iron_helmet',
          durability: { current: 150, max: 165 },
          enchantments: [{ id: 'protection', level: EnchantmentLevel(4) }],
        },
      },
    })).toStrictEqual([
      {
        item: 'diamond_pickaxe',
        count: 1,
        at: { x: 0, y: 64, z: 0 },
        durability: { current: 1500, max: 1561 },
        customName: 'Fortune Miner',
        ...droppedItemComponentsOf(stackOf('diamond_pickaxe', 1)),
        enchantments: [{ id: 'fortune', level: 3 }],
      },
      {
        item: 'iron_helmet',
        count: 1,
        at: { x: 0, y: 64, z: 0 },
        durability: { current: 150, max: 165 },
        customName: 'Deep Guard',
        ...droppedItemComponentsOf(stackOf('iron_helmet', 1)),
        enchantments: [{ id: 'protection', level: 4 }],
      },
    ])
  })
})
