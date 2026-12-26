import { expect, test } from '@playwright/test'

import { callQa } from './helpers/qa'
import { lockOnCanvas, startWorld } from './helpers/screens'

test('shows fishing feedback until the line is reeled in', async ({ page }) => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedFishingEncounter')
  await lockOnCanvas(page)
  await page.locator('#game-canvas').click({ button: 'right' })
  await expect(page.locator('body')).toHaveAttribute('data-fishing-phase', 'waiting')
  const feedback = page.locator('[data-screen="S33"][data-screen-state="fishing"]')
  await expect(feedback).toBeVisible()
  await page.locator('#game-canvas').click({ button: 'right' })
  await expect(page.locator('body')).toHaveAttribute('data-fishing-phase', 'idle')
  await expect(feedback).toHaveCount(0)
})
