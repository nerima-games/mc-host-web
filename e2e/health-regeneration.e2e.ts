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
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('health-regeneration')

type GameplaySnapshot = {
  readonly vitals: {
    readonly healthPoints: number
    readonly maxHealthPoints: number
    readonly hungerPoints: number
  }
  readonly fall: {
    readonly grounded: boolean
  }
}

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

test('a fed, standing player regenerates health over time after taking damage', { tag: CATALOG_TAGS }, async ({ page }) => {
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
    const transitions: Array<{ before: number; after: number }> = []
    Object.assign(window, { healthTickTransitions: transitions })
    window.addEventListener('mc-health-tick', (event) => {
      const { before, after } = (event as CustomEvent<{ before: number; after: number }>).detail
      transitions.push({ before, after })
    })
  })

  // gameplay.damage applies a fixed 4-point generic hit.
  const damaged = await callQa<GameplaySnapshot>(page, 'gameplay.damage')
  await page.waitForTimeout(2_000)
  expect(damaged.vitals.healthPoints).toBe(seeded.vitals.healthPoints - 4)
  // Still well fed — no walking/jumping/attacking happened, so no
  // exhaustion has accumulated from activity, only from the regen itself.
  expect(damaged.vitals.hungerPoints).toBeGreaterThanOrEqual(18)

  const transitions = await waitForSimulationProgress(
    page,
    () => page.evaluate(() => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: (window as unknown as { healthTickTransitions: Array<{ before: number; after: number }> }).healthTickTransitions,
    })),
    (current) => current.length >= 2,
    { description: 'two passive regen ticks heal 1 HP each', backstopMs: 30_000 },
  )
  expect(transitions[0]).toEqual({ before: damaged.vitals.healthPoints, after: damaged.vitals.healthPoints + 1 })
  expect(transitions[1]).toEqual({ before: damaged.vitals.healthPoints + 1, after: damaged.vitals.healthPoints + 2 })
  expect(transitions[1]?.after).toBeLessThanOrEqual(damaged.vitals.maxHealthPoints)
})
