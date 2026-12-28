import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { itemStack, StackCount } from '@nerima-games/mc-kernel'
import { anvilOutput, planWorkstationAnvil } from '../apps/web/workstation-anvil'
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
})
