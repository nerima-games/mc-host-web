/**
 * Kelp and seagrass in the loaded ocean at the spawn of seed 20260728, against
 * the densities mc-worldgen's `ocean-depth-parity` test pins: kelp 0.16 per
 * ocean column, seagrass 0.22 of the rest, within five standard errors.
 */
import { expect, test } from '@playwright/test'

import { surveyAquaticPlants } from './helpers/world-columns'
import { observeAt, recordStateChanges, startWorld, stateChangesOf } from './helpers/world'

const KELP_CHANCE = 0.16
const SEAGRASS_CHANCE = (1 - KELP_CHANCE) * 0.22

const expectDensity = (count: number, columns: number, chance: number): void => {
  const tolerance = 5 * Math.sqrt(chance * (1 - chance) / columns)
  expect(count / columns).toBeGreaterThan(chance - tolerance)
  expect(count / columns).toBeLessThan(chance + tolerance)
}

test('grows kelp and seagrass under water at the reference densities', { tag: '@ledger:gap/ocean-depth' }, async ({ page }, testInfo) => {
  await startWorld(page, `ocean-${crypto.randomUUID()}`)

  const columns = await observeAt(page, 8, 8)
  expect(new Set(columns.map(({ biome }) => biome))).toEqual(new Set(['ocean']))
  const survey = surveyAquaticPlants(columns)

  expectDensity(survey.kelp, survey.columns, KELP_CHANCE)
  expectDensity(survey.seagrass, survey.columns, SEAGRASS_CHANCE)
  expect(survey.tallestKelp).toBeGreaterThan(1)
  expect(survey.tallestKelp).toBeLessThanOrEqual(8)
  expect(survey.exposedKelp).toBe(0)
  recordStateChanges(testInfo, await stateChangesOf(page))
})
