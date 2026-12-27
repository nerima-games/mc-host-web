import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { EnchantmentLevel, itemStacksCanMerge, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'

import {
  enchantedItemOf,
  enchantedItemWithLevels,
  enchantmentsOf,
  projectEnchantedItem,
  sameEnchantments,
  withEnchantments,
} from '../apps/web/enchanted-item-state'

// Fixture literals are in-range stack counts.
const stackOf = (item: ItemType, count: number) => Result.getOrThrow(itemStack(item, count))

describe('enchanted item state', () => {
  const efficiency = [{ id: 'efficiency' as const, level: EnchantmentLevel(3) }]

  it('uses authoritative durability for a damageable item', () => {
    expect(projectEnchantedItem(
      withEnchantments(stackOf('diamond_pickaxe', 1), efficiency),
      { current: 1400, max: 1561 },
    )).toEqual({
      item: 'diamond_pickaxe',
      durability: { current: 1400, max: 1561 },
      enchantments: [{ id: 'efficiency', level: 3 }],
    })
  })

  it('projects a plain item without enchantments', () => {
    expect(projectEnchantedItem(stackOf('iron_sword', 1), { current: 250, max: 250 })).toEqual({
      item: 'iron_sword',
      durability: { current: 250, max: 250 },
      enchantments: [],
    })
  })

  it('projects nothing for an enchantment the item cannot have', () => {
    expect(projectEnchantedItem(
      withEnchantments(stackOf('iron_sword', 1), efficiency),
      { current: 250, max: 250 },
    )).toBeNull()
  })

  it('keeps enchantments in the stack under their resource locations', () => {
    const plain = stackOf('diamond_pickaxe', 1)
    const enchanted = withEnchantments(plain, efficiency)

    expect(enchanted.components.enchantments).toEqual({ 'minecraft:efficiency': 3 })
    expect(enchantmentsOf(enchanted)).toEqual(efficiency)
    expect(enchantedItemOf(enchanted, null)).toEqual({ item: 'diamond_pickaxe', durability: null, enchantments: efficiency })
    expect(sameEnchantments(plain, enchanted)).toBe(false)
    const cleared = withEnchantments(enchanted, [])
    expect(cleared).toEqual(plain)
    expect(itemStacksCanMerge(cleared, plain)).toBe(true)
    expect(enchantedItemOf(plain, null)).toBeUndefined()
  })

  it('brands raw enchantment levels from mc-server shared rules', () => {
    expect(Result.getOrThrow(enchantedItemWithLevels({
      item: 'diamond_pickaxe',
      durability: { current: 1500, max: 1561 },
      enchantments: [{ id: 'efficiency', level: 5 }, { id: 'unbreaking', level: 3 }],
    }))).toEqual({
      item: 'diamond_pickaxe',
      durability: { current: 1500, max: 1561 },
      enchantments: [
        { id: 'efficiency', level: EnchantmentLevel(5) },
        { id: 'unbreaking', level: EnchantmentLevel(3) },
      ],
    })
  })

  it('rejects a raw enchantment level outside the kernel range', () => {
    for (const level of [256, -1, 1.5]) {
      expect(Result.isFailure(enchantedItemWithLevels({
        item: 'diamond_pickaxe',
        durability: null,
        enchantments: [{ id: 'efficiency', level: 2 }, { id: 'fortune', level }],
      }))).toBe(true)
    }
  })
})
