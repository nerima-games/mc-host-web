/**
 * No prior e2e coverage of passive regen — damage is thoroughly covered
 * (fall-damage.e2e.ts, environmental-contact-damage.e2e.ts,
 * survival-combat.e2e.ts) but nothing exercises recovery over time.
 *
 * The mechanic, read from @nerima-games/mc-sim's
 * dist/domain/vitals-hunger.js: `advanceFoodTimer` heals 1 HP when
 * `healthPoints < maxHealthPoints` and
 * `hungerPoints >= REGEN_HUNGER_THRESHOLD` (18, spawn is 20/20), and each
 * regen tick adds EXHAUSTION_PER_REGEN (6) exhaustion, which only converts to
 * lost hunger once accumulated exhaustion crosses EXHAUSTION_PER_POINT (4)
 * AND spawn saturation (5) is exhausted first — so a player who spawns,
 * takes damage, and stands still stays above the regen threshold for several
 * ticks before hunger itself starts falling.
 */
import { expect, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { regenerationHeals, type NutritionSnapshot } from './helpers/regeneration'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('health-regeneration')

type GameplaySnapshot = {
  readonly vitals: NutritionSnapshot & {
    readonly healthPoints: number
    readonly maxHealthPoints: number
    readonly hungerPoints: number
  }
  readonly fall: {
    readonly grounded: boolean
  }
  readonly environmentalContact: {
    readonly simulationElapsedSecs: number
  }
}

// Saturated regeneration heals once per this much simulation time.
const SATURATED_REGEN_SECS = 0.5

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

test('a fed, standing player regenerates health over time after taking damage', { tag: CATALOG_TAGS.concat('@ledger:survival/health-fall-regen') }, async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedSmokeGroundingEncounter')
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.fall.grounded,
    { description: 'player settles onto flat QA terrain' },
  )
  expect(seeded.vitals.healthPoints).toBe(seeded.vitals.maxHealthPoints)
  expect(seeded.vitals.hungerPoints).toBe(20)

  await page.evaluate(() => {
    const observation: {
      samples: Array<{ vitals: GameplaySnapshot['vitals']; simulationElapsedSecs: number }>
      error: string | null
    } = { samples: [], error: null }
    Object.assign(window, { healthObservation: observation })
    const observe = async (): Promise<void> => {
      try {
        await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
        const transport = window.__NERIMA_GAMES_QA__
        if (transport === undefined) throw new Error('missing QA transport')
        const result = await transport.dispatch('gameplay', 'snapshot', null)
        if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
        const value = result.value as GameplaySnapshot
        const health = value.vitals.healthPoints
        if (health < value.vitals.maxHealthPoints || observation.samples.length > 0) {
          if (observation.samples.at(-1)?.vitals.healthPoints !== health) {
            const { simulationElapsedSecs } = value.environmentalContact
            observation.samples.push({ vitals: value.vitals, simulationElapsedSecs })
          }
          if (health >= value.vitals.maxHealthPoints) return
        }
        void observe()
      } catch (error) {
        observation.error = String(error)
      }
    }
    void observe()
  })

  // gameplay.damage applies a fixed 4-point generic hit.
  const damaged = await callQa<GameplaySnapshot>(page, 'gameplay.damage')
  expect(damaged.vitals.healthPoints).toBe(seeded.vitals.healthPoints - 4)
  // Still well fed — no walking/jumping/attacking happened, so no
  // exhaustion has accumulated from activity, only from the regen itself.
  expect(damaged.vitals.hungerPoints).toBeGreaterThanOrEqual(18)

  const observation = await waitForSimulationProgress(
    page,
    () => page.evaluate(() => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: (window as unknown as {
        healthObservation: {
          samples: Array<{ vitals: GameplaySnapshot['vitals']; simulationElapsedSecs: number }>
          error: string | null
        }
      }).healthObservation,
    })),
    (current) => current.error !== null || current.samples.at(-1)?.vitals.healthPoints === damaged.vitals.maxHealthPoints,
    { description: 'passive regeneration reaches full health', backstopMs: 30_000 },
  )
  expect(observation.error).toBeNull()
  for (const { vitals } of observation.samples) {
    expect(vitals.healthPoints - damaged.vitals.healthPoints).toBeCloseTo(regenerationHeals(damaged.vitals, vitals), 5)
  }
  const start = observation.samples.findIndex(({ vitals }) => vitals.healthPoints === damaged.vitals.healthPoints + 2)
  expect(start).toBeGreaterThanOrEqual(0)
  const lastHeals = observation.samples.slice(start, start + 3)
  expect(lastHeals.map(({ vitals }) => vitals.healthPoints)).toEqual([
    damaged.vitals.healthPoints + 2,
    damaged.vitals.healthPoints + 3,
    damaged.vitals.maxHealthPoints,
  ])
  // A frame runs several ticks, so observations do not fall on the heals.
  // The food timer counts from the latest heal, which dates it exactly.
  const [first, last] = [lastHeals[0], lastHeals[2]].map((sample) =>
    (sample?.simulationElapsedSecs ?? Number.NaN) - (sample?.vitals.foodTimerSecs ?? Number.NaN))
  expect((last ?? Number.NaN) - (first ?? Number.NaN)).toBeCloseTo(2 * SATURATED_REGEN_SECS, 6)
})
