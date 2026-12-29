import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { itemStack, StackCount } from '@nerima-games/mc-kernel'
import { clickWorkstationSlot } from '../apps/web/workstation-clicks'
import type { HeldItem } from '../apps/web/slot-moves'

const dirt: HeldItem = { stack: Result.getOrThrow(itemStack('dirt', StackCount(2))), name: undefined }
const named: HeldItem = { stack: { ...Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1))), durability: { current: 3, max: 250 } }, name: 'Tool' }

describe('workstation input slots', () => {
  it('leaves all but one item on the cursor in the enchanting item slot', () => {
    const next = clickWorkstationSlot('enchanting', 0, undefined, dirt, 'left')
    expect(next?.slot?.stack.count).toBe(1)
    expect(next?.hand?.stack.count).toBe(1)
  })
  it('rejects a non-lapis item in the lapis slot', () => {
    expect(clickWorkstationSlot('enchanting', 1, undefined, dirt, 'left')).toBeUndefined()
  })
  it('puts one item on right click and returns the complete named tool on pickup', () => {
    expect(clickWorkstationSlot('anvil', 0, undefined, dirt, 'right')?.slot?.stack.count).toBe(1)
    expect(clickWorkstationSlot('anvil', 0, named, undefined, 'left')?.hand).toEqual(named)
  })
})
