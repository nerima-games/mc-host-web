import { blockIdOf } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { miningWearOf } from '../apps/web/tick/mining-tool-wear'

const stone = Option.getOrThrow(blockIdOf('stone'))

describe('miningWearOf', () => {
  it.each([
    ['wooden_pickaxe', 1],
    ['gold_pickaxe', 1],
    ['netherite_axe', 1],
    ['gold_shovel', 1],
    ['stone_hoe', 1],
    ['shears', 1],
    ['iron_sword', 2],
    ['bow', 0],
    ['fishing_rod', 0],
    ['flint_and_steel', 0],
    ['iron_helmet', 0],
    ['stone', 0],
  ] as const)('charges %s %i for a block', (item, wear) => {
    expect(miningWearOf(item, stone)).toBe(wear)
  })

  it('charges nothing for a block without hardness', () => {
    expect(miningWearOf('iron_sword', Option.getOrThrow(blockIdOf('dandelion')))).toBe(0)
  })
})
