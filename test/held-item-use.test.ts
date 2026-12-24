import { describe, expect, it } from '@effect/vitest'
import { EntityKind, itemStack, StackCount } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import { animalUseOf, emptiedSlots } from '../apps/web/tick/held-item-use'

describe('held item use on an animal', () => {
  it('shears only a sheep', () => {
    expect(animalUseOf(EntityKind('sheep'), 'shears')).toBe('ShearAnimal')
    expect(animalUseOf(EntityKind('cow'), 'shears')).toBeUndefined()
  })

  it('feeds an animal its own food only', () => {
    expect(animalUseOf(EntityKind('cow'), 'wheat')).toBe('FeedAnimal')
    expect(animalUseOf(EntityKind('chicken'), 'wheat')).toBeUndefined()
    expect(animalUseOf(EntityKind('zombie'), 'wheat')).toBeUndefined()
  })
})

describe('slots a use emptied', () => {
  it('names only the slots that held a stack and now hold none', () => {
    const meal = Result.getOrThrow(itemStack('bone_meal', StackCount(1)))
    const before = emptyPlayerStorage().inventory.slots.map((_, index) => index === 2 || index === 3 ? meal : undefined)
    const after = before.map((stack, index) => index === 2 ? undefined : stack)

    expect(emptiedSlots(before, after)).toEqual([2])
  })
})
