import { Result } from 'effect'
import type { ItemType } from '@nerima-games/mc-kernel'
import { emptyFurnaceState, furnaceState, itemStack, VANILLA_SMELTING_RECIPES, type FurnaceState } from '@nerima-games/mc-sim'
import { planFurnaceAdvance } from '@nerima-games/mx-gameplay'
import { describe, expect, it } from 'vitest'
import { advanceFurnaceRuntime, furnaceExperience } from '../apps/web/furnace-runtime'

// Fixture literals are in-range stack counts, a valid furnace snapshot and finite non-negative seconds.
const stackOf = (item: ItemType, count: number) => Result.getOrThrow(itemStack(item, count))
const planOf = (...args: Parameters<typeof planFurnaceAdvance>) => Result.getOrThrow(planFurnaceAdvance(...args))

const fueledFurnace = (): FurnaceState => Result.getOrThrow(furnaceState({
  input: stackOf('raw_iron', 1),
  fuel: stackOf('coal', 1),
}))

describe('furnace web runtime', () => {
  it('leaves an empty furnace unchanged', () => {
    const state = Result.getOrThrow(emptyFurnaceState())

    const outcome = advanceFurnaceRuntime(state, planOf(state, 1))

    expect(outcome.state).toEqual(state)
    expect(outcome._tag).toBe('Applied')
    expect(outcome.changed).toBe(false)
  })

  it('advances a fueled furnace through the gameplay plan boundary', () => {
    const state = fueledFurnace()
    const outcome = advanceFurnaceRuntime(state, planOf(state, 10))

    expect(outcome._tag).toBe('Applied')
    expect(outcome.changed).toBe(true)
    // mc-kernel 0.17.0 ItemSlot = ItemStack | undefined (dist/domain/item/item-stack.d.ts): FurnaceState.input/fuel empty slots are `undefined`, not `null`.
    expect(outcome.state.input).toBeUndefined()
    expect(outcome.state.fuel).toBeUndefined()
    expect(outcome.state.output).toEqual(stackOf('iron_ingot', 1))
  })

  it('reports time deferred by the bounded gameplay plan', () => {
    const state = fueledFurnace()
    const outcome = advanceFurnaceRuntime(state, planOf(state, 12))

    expect(outcome.advancedSecs).toBe(10)
    expect(outcome.deferredSecs).toBe(2)
  })

  it('rejects a plan when the host-owned snapshot changed before apply', () => {
    const state = fueledFurnace()
    const plan = planOf(state, 1)
    const changed = { ...state, fuel: undefined }

    const outcome = advanceFurnaceRuntime(changed, plan)

    expect(outcome.state).toEqual(changed)
    expect(outcome._tag).toBe('Stale')
    expect(outcome.changed).toBe(false)
    expect(outcome.advancedSecs).toBe(0)
    expect(outcome.deferredSecs).toBe(1)
  })
})

describe('furnace experience', () => {
  it('pays the recipe value for every removed item', () => {
    expect(furnaceExperience('gold_ingot', 3, 0)).toBe(3)
    expect(furnaceExperience('iron_ingot', 10, 0.99)).toBe(7)
    expect(furnaceExperience('gold_ingot', 0, 0)).toBe(0)
  })

  it('turns the fractional part into the chance of one more point', () => {
    // Three iron ingots are worth 2.1.
    expect(furnaceExperience('iron_ingot', 3, 0.09)).toBe(3)
    expect(furnaceExperience('iron_ingot', 3, 0.11)).toBe(2)
  })

  it('pays nothing for an item no recipe smelts into', () => {
    expect(furnaceExperience('dirt', 64, 0)).toBe(0)
  })

  // The host derives experience from the output item alone, so recipes sharing an output must agree.
  it('has one experience value per smelting output', () => {
    for (const recipe of VANILLA_SMELTING_RECIPES) {
      const same = VANILLA_SMELTING_RECIPES.filter((other) => other.output.item === recipe.output.item)
      expect(new Set(same.map((other) => other.experience)).size, recipe.output.item).toBe(1)
    }
  })
})
