import {
  applyFurnaceAdvance,
  furnaceAdvanceChanged,
  type FurnaceAdvancePlan,
} from '@nerima-games/mx-gameplay'
import type { ItemType } from '@nerima-games/mc-kernel'
import { VANILLA_SMELTING_RECIPES, type FurnaceState } from '@nerima-games/mc-sim'

export type FurnaceRuntimeOutcome = {
  readonly _tag: 'Applied' | 'Stale'
  readonly state: FurnaceState
  readonly changed: boolean
  readonly advancedSecs: number
  readonly deferredSecs: number
}

export const advanceFurnaceRuntime = (
  current: FurnaceState,
  plan: FurnaceAdvancePlan,
): FurnaceRuntimeOutcome => {
  const applied = applyFurnaceAdvance(current, plan)

  return {
    _tag: applied._tag === 'Applied' ? 'Applied' : 'Stale',
    state: applied.state,
    changed: applied._tag === 'Applied' && furnaceAdvanceChanged(plan),
    advancedSecs: applied._tag === 'Applied' ? plan.advancedSecs : 0,
    deferredSecs: applied._tag === 'Applied'
      ? plan.deferredSecs
      : plan.advancedSecs + plan.deferredSecs,
  }
}

// Recipes sharing an output carry the same experience, so the removed item alone determines it and
// the furnace saves no counter. A fractional total is the chance of one more point, as in
// https://minecraft.wiki/w/Smelting?oldid=3944313
export const furnaceExperience = (output: ItemType, count: number, roll: number): number => {
  const total = count * (VANILLA_SMELTING_RECIPES.find((recipe) => recipe.output.item === output)?.experience ?? 0)
  const whole = Math.floor(total)
  return roll < total - whole ? whole + 1 : whole
}
