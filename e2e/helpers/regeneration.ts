import { SATURATED_REGEN_TICK_SECS } from '@nerima-games/mc-sim'

export type NutritionSnapshot = {
  readonly hungerPoints: number
  readonly saturation: number
  readonly exhaustion: number
  readonly foodTimerSecs: number
}

// Only use while stationary with no jumping, attacking, mining, eating, or
// other exhaustion sources. Each nutrition point absorbs 4 exhaustion; each
// passive heal costs 6. Health is deliberately absent from this calculation.
export const regenerationHeals = (before: NutritionSnapshot, current: NutritionSnapshot): number => (
  4 * (before.saturation + before.hungerPoints - current.saturation - current.hungerPoints)
  + current.exhaustion - before.exhaustion
) / 6

/** Seconds taken off the food timer between two readings `elapsedSecs` of simulated time apart. */
export const foodTimerSpentSecs = (
  before: NutritionSnapshot,
  current: NutritionSnapshot,
  elapsedSecs: number,
): number => before.foodTimerSecs + elapsedSecs - current.foodTimerSecs

/**
 * The least `foodTimerSpentSecs` that `heals` heals can leave: every heal takes
 * its interval off the food timer, and the saturated interval is the shortest.
 */
export const minimumHealCostSecs = (heals: number): number =>
  SATURATED_REGEN_TICK_SECS * Math.round(heals) - 1e-9
