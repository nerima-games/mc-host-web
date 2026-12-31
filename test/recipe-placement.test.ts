import { EnchantmentLevel, itemStack, StackCount, VANILLA_CRAFTING_RECIPES, type ItemType } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { planRecipePlacement } from '../apps/web/recipe-placement'
import { withEnchantments } from '../apps/web/enchanted-item-state'
import type { HeldItem } from '../apps/web/slot-moves'

const stack = (item: ItemType, count: number): HeldItem => ({
  stack: Result.getOrThrow(itemStack(item, StackCount(count))), name: undefined,
})
const recipe = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'oak_planks')!
const storageWith = (...items: ReadonlyArray<HeldItem>) => {
  const initial = emptyPlayerStorage()
  return { ...initial, inventory: { slots: initial.inventory.slots.map((slot, index) => items[index]?.stack ?? slot) } }
}

describe('recipe placement planning', () => {
  it('returns the old grid and transfers one ingredient without losing metadata', () => {
    const sword = withEnchantments(stack('iron_sword', 1).stack, [{ id: 'sharpness', level: EnchantmentLevel(1) }])
    const named: HeldItem = { name: 'Tool', stack: { ...sword, durability: { current: 3, max: 250 } } }
    const storage = storageWith(stack('oak_log', 2))
    const result = planRecipePlacement(recipe, 2, storage, new Map(), [named, undefined, undefined, undefined])
    expect(result?.inputs[0]?.stack.item).toBe('oak_log')
    expect(result?.inputs[0]?.stack.count).toBe(1)
    expect(result?.storage.inventory.slots[0]?.count).toBe(1)
    expect(result?.storage.inventory.slots[1]?.item).toBe('iron_sword')
    expect(result?.storage.inventory.slots[1]?.components).toEqual(sword.components)
    expect(result?.storage.inventoryDurability[1]).toEqual(named.stack.durability)
    expect(result?.names.get('1')).toBe('Tool')
  })

  it('does not merge returned items whose durability maxima differ', () => {
    const initial = storageWith(stack('oak_log', 1), stack('dirt', 1))
    const storage = { ...initial, inventoryDurability: initial.inventoryDurability.map((value, index) => index === 1 ? { current: 1, max: 10 } : value) }
    const dirt = stack('dirt', 1)
    const old: HeldItem = { ...dirt, stack: { ...dirt.stack, durability: { current: 1, max: 20 } } }
    const result = planRecipePlacement(recipe, 2, storage, new Map(), [old])
    expect(result?.storage.inventory.slots[1]?.count).toBe(1)
    expect(result?.storage.inventoryDurability[1]).toEqual({ current: 1, max: 10 })
    expect(result?.storage.inventory.slots[2]?.item).toBe('dirt')
    expect(result?.storage.inventoryDurability[2]).toEqual({ current: 1, max: 20 })
  })

  it('leaves everything unchanged when an old grid item cannot be returned', () => {
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index === 0 ? 'oak_log' : 'dirt', 64).stack) } }
    const old = [stack('iron_pickaxe', 1), undefined, undefined, undefined]
    const before = structuredClone(storage)
    expect(planRecipePlacement(recipe, 2, storage, new Map(), old)).toBeUndefined()
    expect(storage).toEqual(before)
    expect(old[0]?.stack.item).toBe('iron_pickaxe')
  })

  it('returns the old grid into the slot freed by its last ingredient', () => {
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index === 0 ? 'oak_log' : 'dirt', index === 0 ? 1 : 64).stack) } }
    const old = [stack('iron_pickaxe', 1), undefined, undefined, undefined]
    const before = structuredClone(storage)
    const result = planRecipePlacement(recipe, 2, storage, new Map(), old)
    expect(result?.inputs[0]?.stack.item).toBe('oak_log')
    expect(result?.inputs[0]?.stack.count).toBe(1)
    expect(result?.storage.inventory.slots[0]?.item).toBe('iron_pickaxe')
    expect(storage).toEqual(before)
    expect(old[0]?.stack.item).toBe('iron_pickaxe')
  })

  it('uses the smaller matching stack to make room for the old grid', () => {
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index < 2 ? 'oak_log' : 'dirt', index === 1 ? 1 : 64).stack) } }
    const result = planRecipePlacement(recipe, 2, storage, new Map(), [stack('iron_pickaxe', 1)])
    expect(result?.storage.inventory.slots[0]?.count).toBe(64)
    expect(result?.storage.inventory.slots[1]?.item).toBe('iron_pickaxe')
    expect(result?.inputs[0]?.stack.item).toBe('oak_log')
  })

  it('uses ingredients from the old grid and inventory before returning the remainder', () => {
    const torch = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'torch')!
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index === 0 ? 'stick' : 'dirt', index === 0 ? 1 : 64).stack) } }
    const result = planRecipePlacement(torch, 2, storage, new Map(), [stack('coal', 1), stack('iron_pickaxe', 1)])
    expect(result?.storage.inventory.slots[0]?.item).toBe('iron_pickaxe')
    expect(result?.inputs[0]?.stack.item).toBe('coal')
    expect(result?.inputs[2]?.stack.item).toBe('stick')
  })

  it('keeps a matching stack for the old grid when another ingredient can free a slot', () => {
    const torch = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'torch')!
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index === 0 ? 'coal' : index === 1 ? 'charcoal' : index === 2 ? 'stick' : 'dirt', index < 2 ? 1 : 64).stack) } }
    const result = planRecipePlacement(torch, 2, storage, new Map(), [stack('coal', 1), stack('iron_pickaxe', 1)])
    expect(result?.storage.inventory.slots[0]?.count).toBe(2)
    expect(result?.storage.inventory.slots[1]?.item).toBe('iron_pickaxe')
    expect(result?.inputs[0]?.stack.item).toBe('charcoal')
  })

  it('merges compatible partial stacks when that makes room for the old grid', () => {
    const initial = emptyPlayerStorage()
    const storage = { ...initial, inventory: { slots: initial.inventory.slots.map((_, index) => stack(index === 0 ? 'oak_log' : index < 3 ? 'dirt' : 'cobblestone', index === 1 || index === 2 ? 32 : 64).stack) } }
    const before = structuredClone(storage)
    const enchanted = withEnchantments(stack('iron_sword', 1).stack, [{ id: 'sharpness', level: EnchantmentLevel(1) }])
    const old: HeldItem = { name: 'Named sword', stack: { ...enchanted, durability: { current: 3, max: 250 } } }
    const result = planRecipePlacement(recipe, 2, storage, new Map([['equipment:head', 'Named helmet']]), [old])
    const swordIndex = result?.storage.inventory.slots.findIndex((item) => item?.item === 'iron_sword') ?? -1
    expect(swordIndex).toBeGreaterThanOrEqual(0)
    expect(result?.storage.inventory.slots[swordIndex]?.components).toEqual(enchanted.components)
    expect(result?.storage.inventoryDurability[swordIndex]).toEqual(old.stack.durability)
    expect(result?.names.get(String(swordIndex))).toBe('Named sword')
    expect(result?.storage.inventory.slots.filter((item) => item?.item === 'dirt').reduce((sum, item) => sum + (item?.count ?? 0), 0)).toBe(64)
    expect(result?.names.get('equipment:head')).toBe('Named helmet')
    expect(result?.inputs[0]?.stack.item).toBe('oak_log')
    expect(storage).toEqual(before)
  })

  it('leaves everything unchanged when the recipe materials are missing', () => {
    const storage = storageWith(stack('dirt', 1))
    const old = [stack('iron_pickaxe', 1), undefined, undefined, undefined]
    const before = structuredClone(storage)
    expect(planRecipePlacement(recipe, 2, storage, new Map(), old)).toBeUndefined()
    expect(storage).toEqual(before)
    expect(old[0]?.stack.item).toBe('iron_pickaxe')
  })

  it('does not explore combinations of many candidate stacks when a material is missing', () => {
    const piston = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'piston')!
    const storage = storageWith(...Array.from({ length: 15 }, () => stack('oak_planks', 1)),
      ...Array.from({ length: 15 }, () => stack('cobblestone', 1)), stack('iron_ingot', 1))
    const old = [stack('dirt', 1), ...Array.from({ length: 8 }, () => undefined)]
    const before = structuredClone(storage)
    expect(planRecipePlacement(piston, 3, storage, new Map(), old)).toBeUndefined()
    expect(storage).toEqual(before)
    expect(old[0]?.stack.item).toBe('dirt')
  })

  it('reassigns an overlapping ingredient so both cells can be filled', () => {
    const torch = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'torch')!
    if (torch._tag !== 'Shaped') throw new Error('missing shaped torch recipe')
    const choice = torch.pattern.cells[0]
    if (choice?._tag !== 'AnyOf') throw new Error('missing coal choice')
    const coal = choice.options.find((option) => option._tag === 'Exact' && option.item === 'coal')!
    const overlap = { ...torch, pattern: { ...torch.pattern, cells: [choice, coal] } }
    const result = planRecipePlacement(overlap, 2, storageWith(stack('coal', 1), stack('charcoal', 1)), new Map(), [])
    expect(result?.inputs[0]?.stack.item).toBe('charcoal')
    expect(result?.inputs[2]?.stack.item).toBe('coal')
  })
})
