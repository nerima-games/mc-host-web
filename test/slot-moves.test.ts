import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { itemStack, StackCount } from '@nerima-games/mc-kernel'
import { durabilityForItem, type ItemStack } from '@nerima-games/mc-sim'

import { clickSlot, quickMoveSteps, swapWithHotbar, type HeldItem, type SlotContent } from '../apps/web/slot-moves'

const held = (item: ItemStack['item'], count = 1, name?: string): HeldItem => ({
  stack: { ...Result.getOrThrow(itemStack(item, StackCount(count))), ...(durabilityForItem(item) === null ? {} : { durability: durabilityForItem(item)! }) },
  name,
})
const brief = (content: SlotContent) => content === undefined ? undefined : [content.stack.item, content.stack.count]
const INVENTORY = { _tag: 'Inventory', slotIndex: 0 } as const
const HEAD = { _tag: 'Equipment', slot: 'head' } as const

describe('clickSlot', () => {
  it.each([
    ['left takes all', held('dirt', 5), undefined, 'left', undefined, ['dirt', 5]],
    ['right takes the larger half', held('dirt', 5), undefined, 'right', ['dirt', 2], ['dirt', 3]],
    ['left places all', undefined, held('dirt', 5), 'left', ['dirt', 5], undefined],
    ['right places one', undefined, held('dirt', 5), 'right', ['dirt', 1], ['dirt', 4]],
    ['left fills a stack and keeps the rest', held('dirt', 60), held('dirt', 5), 'left', ['dirt', 64], ['dirt', 1]],
    ['right adds one', held('dirt', 60), held('dirt', 5), 'right', ['dirt', 61], ['dirt', 4]],
    ['another item changes places', held('dirt', 60), held('stone', 5), 'right', ['stone', 5], ['dirt', 60]],
    ['another name changes places', held('dirt', 6, 'Soil'), held('dirt', 5), 'left', ['dirt', 5], ['dirt', 6]],
  ] as const)('%s', (_name, slot, hand, button, slotAfter, handAfter) => {
    const next = clickSlot(INVENTORY, slot, hand, button)

    expect([brief(next?.slot), brief(next?.hand)]).toEqual([slotAfter, handAfter])
  })

  it('changes nothing for two empty sides, a full stack, or an item the slot does not take', () => {
    expect(clickSlot(INVENTORY, undefined, undefined, 'left')).toBeUndefined()
    expect(clickSlot(INVENTORY, held('dirt', 64), held('dirt', 5), 'left')).toBeUndefined()
    expect(clickSlot(HEAD, undefined, held('iron_boots'), 'left')).toBeUndefined()
    expect(clickSlot(HEAD, held('iron_helmet'), held('dirt', 2), 'left')).toBeUndefined()
  })
})

describe('swapWithHotbar', () => {
  it('moves to an empty side, exchanges two stacks, and refuses what the slot does not take', () => {
    expect(brief(swapWithHotbar(HEAD, held('iron_helmet'), undefined)?.hotbar)).toEqual(['iron_helmet', 1])
    expect(brief(swapWithHotbar(HEAD, undefined, held('iron_helmet'))?.slot)).toEqual(['iron_helmet', 1])
    const exchanged = swapWithHotbar(HEAD, held('iron_helmet'), held('diamond_helmet'))
    expect([brief(exchanged?.slot), brief(exchanged?.hotbar)]).toEqual([['diamond_helmet', 1], ['iron_helmet', 1]])
    expect(swapWithHotbar(HEAD, held('iron_helmet'), held('dirt', 3))).toBeUndefined()
    expect(swapWithHotbar(HEAD, undefined, undefined)).toBeUndefined()
  })
})

describe('quickMoveSteps', () => {
  const steps = (moving: HeldItem, contents: ReadonlyArray<SlotContent>) =>
    quickMoveSteps(moving, contents.map((content, target) => ({ target, content })))
      .map(({ target, count, result }) => [target, count, result.stack.count])

  it('fills matching stacks, then empty slots, and leaves what does not fit', () => {
    expect(steps(held('dirt', 10), [undefined, held('stone', 1), held('dirt', 60), undefined]))
      .toEqual([[2, 4, 64], [0, 6, 6]])
    expect(steps(held('dirt', 10), [held('dirt', 60, 'Soil'), held('dirt', 60)])).toEqual([[1, 4, 64]])
    expect(steps(held('iron_sword'), [held('iron_sword')])).toEqual([])
  })
})
