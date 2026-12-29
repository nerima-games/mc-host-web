import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { EnchantmentLevel, itemStack, StackCount } from '@nerima-games/mc-kernel'
import { anvilOutput, planWorkstationAnvil } from '../apps/web/workstation-anvil'
import { withEnchantments } from '../apps/web/enchanted-item-state'
import { enchantedBook } from './fixtures/enchanted-book'
import type { HeldItem } from '../apps/web/slot-moves'

const tool: HeldItem = { stack: { ...Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1))), durability: { current: 100, max: 250 } }, name: undefined }
const iron: HeldItem = { stack: Result.getOrThrow(itemStack('iron_ingot', StackCount(3))), name: undefined }

describe('anvil inputs', () => {
  it('uses the provided material and preserves the rest', () => {
    const plan = planWorkstationAnvil(tool, iron, '')
    expect(plan?.plan.ok).toBe(true)
    if (plan?.plan.ok) {
      expect(plan.plan.materialCost).toBeGreaterThan(0)
      expect(anvilOutput(tool, plan.plan.output)?.stack.durability?.current).toBeGreaterThan(100)
    }
  })
  it('does not take a material from the inventory when the input is empty', () => {
    const plan = planWorkstationAnvil(tool, undefined, '')
    expect(plan?.plan.ok).toBe(false)
  })
  it('can rename the supplied item without a second input', () => {
    const plan = planWorkstationAnvil(tool, undefined, 'Miner')
    expect(plan?.plan.ok).toBe(true)
    if (plan?.plan.ok) expect(plan.plan.output.customName).toBe('Miner')
  })
  it('rejects iron as a repair material for a diamond tool', () => {
    const diamond: HeldItem = { stack: { ...Result.getOrThrow(itemStack('diamond_pickaxe', StackCount(1))), durability: { current: 1500, max: 1561 } }, name: undefined }
    const plan = planWorkstationAnvil(diamond, iron, '')
    expect(plan?.plan).toMatchObject({ ok: false, reason: 'incompatible-input' })
  })
  it('rejects a right tool with an effect that does not work, even with a rename', () => {
    const right = { ...tool, stack: withEnchantments(tool.stack, [{ id: 'silk_touch', level: EnchantmentLevel(1) }]) }
    expect(planWorkstationAnvil(tool, right, 'Miner')?.plan).toMatchObject({ ok: false, reason: 'incompatible-input' })
  })
  it('does not let a book that changes no enchantment pay for a rename', () => {
    const left = { ...tool, stack: withEnchantments(tool.stack, [{ id: 'efficiency', level: EnchantmentLevel(3) }]) }
    const book: HeldItem = { stack: enchantedBook({ 'minecraft:efficiency': 2 }), name: undefined }
    expect(planWorkstationAnvil(left, book, 'Miner')?.plan).toMatchObject({ ok: false, reason: 'incompatible-input' })
  })
  it('retains an existing unsupported effect through rename and material repair', () => {
    const left = { ...tool, stack: withEnchantments(tool.stack, [{ id: 'silk_touch', level: EnchantmentLevel(1) }]) }
    for (const right of [undefined, iron]) {
      const plan = planWorkstationAnvil(left, right, 'Miner')
      expect(plan?.plan.ok).toBe(true)
      if (plan?.plan.ok) expect(anvilOutput(left, plan.plan.output)?.stack.components.enchantments).toEqual(left.stack.components.enchantments)
    }
  })
  it('repairs with a second tool when its enchantment does not change', () => {
    const enchanted = { ...tool, stack: withEnchantments(tool.stack, [{ id: 'efficiency', level: EnchantmentLevel(3) }]) }
    const right = { ...tool, stack: withEnchantments(tool.stack, [{ id: 'efficiency', level: EnchantmentLevel(2) }]) }
    const plan = planWorkstationAnvil(enchanted, right, '')
    expect(plan?.plan.ok).toBe(true)
    if (plan?.plan.ok) expect(plan.plan.output.durability?.current).toBeGreaterThan(100)
  })
  it.each([
    ['diamond_pickaxe', 1561, 'silk_touch'],
    ['diamond_axe', 1561, 'unbreaking'],
    ['diamond_shovel', 1561, 'unbreaking'],
  ] as const)('repairs %s with maximum durability %i when both tools have %s', (item, max, enchantment) => {
    const stack = { ...Result.getOrThrow(itemStack(item, StackCount(1))), durability: { current: 100, max } }
    const enchanted: HeldItem = { stack: withEnchantments(stack, [{ id: enchantment, level: EnchantmentLevel(1) }]), name: undefined }
    const plan = planWorkstationAnvil(enchanted, enchanted, '')
    expect(plan?.plan.ok).toBe(true)
    if (plan?.plan.ok) expect(plan.plan.output.durability?.current).toBeGreaterThan(100)
  })
  it('accepts a book with an existing silk touch and a working added enchantment', () => {
    const stack = { ...Result.getOrThrow(itemStack('diamond_pickaxe', StackCount(1))), durability: { current: 100, max: 1561 } }
    const left: HeldItem = { stack: withEnchantments(stack, [{ id: 'silk_touch', level: EnchantmentLevel(1) }]), name: undefined }
    const book: HeldItem = { stack: enchantedBook({ 'minecraft:silk_touch': 1, 'minecraft:efficiency': 2 }), name: undefined }
    const plan = planWorkstationAnvil(left, book, '')
    expect(plan?.plan.ok).toBe(true)
    if (plan?.plan.ok) expect(plan.plan.output.enchantments).toEqual(expect.arrayContaining([{ id: 'silk_touch', level: 1 }, { id: 'efficiency', level: 2 }]))
  })
  it('rejects only raising an unsupported existing enchantment', () => {
    const stack = { ...Result.getOrThrow(itemStack('diamond_axe', StackCount(1))), durability: { current: 1561, max: 1561 } }
    const left: HeldItem = { stack: withEnchantments(stack, [{ id: 'unbreaking', level: EnchantmentLevel(1) }]), name: undefined }
    const book: HeldItem = { stack: enchantedBook({ 'minecraft:unbreaking': 1 }), name: undefined }
    expect(planWorkstationAnvil(left, book, '')?.plan).toMatchObject({ ok: false, reason: 'incompatible-input' })
    expect(planWorkstationAnvil(left, book, 'Miner')?.plan.ok).toBe(true)
  })
})
