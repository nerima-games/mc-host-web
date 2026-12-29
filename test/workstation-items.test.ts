import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { itemStack, StackCount } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage } from '@nerima-games/mc-sim'
import { returnWorkstationItems } from '../apps/web/workstation-items'
import type { HeldItem } from '../apps/web/slot-moves'

const named: HeldItem = {
  stack: { ...Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1))), durability: { current: 3, max: 250 } },
  name: 'Tool',
}
const dirt: HeldItem = { stack: Result.getOrThrow(itemStack('dirt', StackCount(2))), name: undefined }

describe('returning workstation items', () => {
  it.each(['close', 'death', 'reload'] as const)('%s returns each item exactly once with metadata', () => {
    const initial = emptyPlayerStorage()
    const result = returnWorkstationItems(initial, new Map(), [named, dirt])
    expect(result.storage.inventory.slots.filter(Boolean)).toHaveLength(2)
    expect(result.storage.inventory.slots[0]).toEqual({ item: named.stack.item, count: named.stack.count, components: named.stack.components })
    expect(result.storage.inventoryDurability[0]).toEqual(named.stack.durability)
    expect(result.names.get('0')).toBe('Tool')
    expect(result.overflow).toEqual([])
    expect(initial.inventory.slots.filter(Boolean)).toHaveLength(0)
  })

  it('preserves all items in overflow when the inventory is full', () => {
    const initial = emptyPlayerStorage()
    const full = { ...initial, inventory: { slots: initial.inventory.slots.map(() => dirt.stack) } }
    const result = returnWorkstationItems(full, new Map(), [named])
    expect(result.storage).toEqual(full)
    expect(result.overflow).toEqual([named])
  })
})
