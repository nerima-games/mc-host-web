import { expect, type Page } from '@playwright/test'

import type { HitFeedbackSnapshot } from '../apps/web/tick/hit-feedback'
import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const feedback = (page: Page): Promise<HitFeedbackSnapshot> => callQa(page, 'hitFeedback.snapshot')

const waitForFeedback = (
  page: Page,
  predicate: (value: HitFeedbackSnapshot) => boolean,
  description: string,
): Promise<HitFeedbackSnapshot> =>
  waitForSimulationProgress(page, () => callQaWithFrames<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot'), predicate, { description })

// Headless Chromium's SwiftShader backend cannot grant pointer lock. Model the
// granted state, then use real mouse input. Hover first: a pointer move after
// the grant would turn the view.
const takePointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const watchPageErrors = (page: Page): ReadonlyArray<string> => {
  const errors: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  return errors
}

const start = async (page: Page): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
}

test('shows particles, hit-stop, an arrow tracer and the damage direction', { tag: '@ledger:combat/hit-feedback' }, async ({ page }) => {
  const errors = watchPageErrors(page)
  await start(page)
  await takePointer(page)

  const encounter = await callQa<{ readonly entities: readonly { readonly id: string; readonly kind: string }[] }>(page, 'gameplay.spawnFullHealthEnderman')
  const target = encounter.entities.find(({ kind }) => kind === 'enderman')
  if (target === undefined) throw new Error('missing melee target')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<{ readonly renderedEntities: readonly { readonly id: string }[] }>(page, 'gameplay.snapshot'),
    ({ renderedEntities }) => renderedEntities.some(({ id }) => id === target.id),
    { description: 'melee target is rendered' },
  )
  const beforeMelee = await feedback(page)
  await page.mouse.down({ button: 'left' })
  await page.waitForTimeout(250)
  await page.mouse.up({ button: 'left' })
  await waitForFeedback(
    page,
    (value) => value.particleBursts > beforeMelee.particleBursts
      && value.hitStops > beforeMelee.hitStops
      && value.skippedDraws > beforeMelee.skippedDraws,
    'melee hit particles and hit-stop',
  )
  await waitForFeedback(page, (value) => !value.hitStopped, 'drawing resumes after the hit-stop')

  await callQa(page, 'gameplay.seedBowProjectileEncounter')
  const beforeShot = await feedback(page)
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(350)
  await page.mouse.up({ button: 'right' })
  await waitForFeedback(page, (value) => value.tracersDrawn > beforeShot.tracersDrawn, 'arrow tracer')

  // The zombie walks in from +x while the player faces -z.
  await callQa(page, 'gameplay.seedZombiePursuitEncounter')
  await expect(page.locator('[data-mx-ui="damage-direction"]')).toHaveAttribute('data-direction', 'right', { timeout: 30_000 })

  expect(errors).toEqual([])
})

test('marks the side of the view an attacker hit from', { tag: '@audit:RN4/damage-feedback' }, async ({ page }) => {
  const errors = watchPageErrors(page)
  await start(page)
  const hud = page.locator('#hud-root [data-mx-ui="crosshair-feedback"]')
  await expect(hud).toBeHidden()

  await callQa(page, 'gameplay.seedZombiePursuitEncounter')

  await expect(hud).toHaveAttribute('data-screen-state', 'damageDirection', { timeout: 30_000 })
  await expect(hud).toHaveAttribute('data-screen', 'S33')
  expect(errors).toEqual([])
})

test('spawns particles from a mined block and lets them expire', { tag: '@audit:RN8/particles' }, async ({ page }) => {
  const errors = watchPageErrors(page)
  await start(page)
  await takePointer(page)
  await callQa(page, 'gameplay.seedChestTransferMetadata')
  await page.keyboard.press('Digit1')
  await callQa(page, 'gameplay.setPose', 2)
  const before = await feedback(page)
  expect(before.particlesActive).not.toBeNull()

  await page.mouse.down({ button: 'left' })
  let burst: HitFeedbackSnapshot
  try {
    burst = await waitForFeedback(page, (value) => value.particleBursts > before.particleBursts, 'block break particles')
  } finally {
    await page.mouse.up({ button: 'left' })
  }
  expect(burst.particlesActive).toBeGreaterThan(before.particlesActive!)

  await waitForFeedback(page, (value) => value.particlesActive! < burst.particlesActive!, 'particles expire')
  expect(errors).toEqual([])
})
