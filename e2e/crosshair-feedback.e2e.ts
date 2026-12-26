import { expect, test } from '@playwright/test'

import { callQa, callQaWithFrames } from './helpers/qa'
import { lockOnCanvas, startWorld } from './helpers/screens'
import { waitForSimulationProgress } from './helpers/simulation-wait'

test('shows fishing feedback only during a bite and hides it when reeled in', async ({ page }) => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedFishingEncounter')
  await lockOnCanvas(page)
  await page.locator('#game-canvas').click({ button: 'right' })
  await expect(page.locator('body')).toHaveAttribute('data-fishing-phase', 'waiting')
  const feedback = page.locator('[data-screen="S33"][data-screen-state="fishing"]')
  await expect(feedback).toHaveCount(0)
  await waitForSimulationProgress(page, () => page.evaluate(() => ({
    frames: Number(document.body.getAttribute('data-frames')),
    value: document.body.getAttribute('data-fishing-phase'),
  })), (phase) => phase === 'bite', { description: 'fishing bite' })
  await expect(feedback).toBeVisible()
  await page.locator('#game-canvas').click({ button: 'right' })
  await expect(page.locator('body')).toHaveAttribute('data-fishing-phase', 'idle')
  await expect(feedback).toHaveCount(0)
})

test('shows the dismount binding for five seconds after boarding', async ({ page }) => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedBoatWaterEncounter')
  await lockOnCanvas(page)
  const canvas = page.locator('#game-canvas')
  await canvas.click({ button: 'right' })
  type BoatSnapshot = { boat: { mounted: boolean } | null }
  await waitForSimulationProgress(page, () => callQaWithFrames<BoatSnapshot>(page, 'gameplay.boatWaterSnapshot'),
    (snapshot) => snapshot.boat !== null, { description: 'boat placement' })
  await canvas.click({ button: 'right' })
  await waitForSimulationProgress(page, () => callQaWithFrames<BoatSnapshot>(page, 'gameplay.boatWaterSnapshot'),
    (snapshot) => snapshot.boat?.mounted === true, { description: 'boat boarding' })
  const feedback = page.locator('[data-screen="S33"][data-screen-state="riding"]')
  await expect(feedback).toContainText('Shift')
  await waitForSimulationProgress(page, () => page.evaluate(() => ({
    frames: Number(document.body.getAttribute('data-frames')),
    value: document.querySelector('[data-screen="S33"][data-screen-state="riding"]') !== null,
  })), (visible) => !visible, { description: 'riding feedback expires' })
})

test('shows bow feedback while drawing and hides it on release', async ({ page }) => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedBowProjectileEncounter')
  await lockOnCanvas(page)
  await page.mouse.down({ button: 'right' })
  const feedback = page.locator('[data-screen="S33"][data-screen-state="bow"]')
  await expect(feedback).toBeVisible()
  await page.mouse.up({ button: 'right' })
  await expect(feedback).toHaveCount(0)
})

