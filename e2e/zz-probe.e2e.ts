import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'

const dump = (page: Page): Promise<string> => page.evaluate(() => {
  for (const id of ['projectile-hud', 'swimming-hud', 'status-effects-hud', 'multiplayer-status', 'fps-counter']) {
    const element = document.getElementById(id)
    if (element === null) continue
    element.hidden = false
    if (id === 'projectile-hud') element.textContent = 'Arrows 1'
    if (id === 'swimming-hud') element.textContent = '8 / 10'
    if (id === 'status-effects-hud') element.textContent = 'speed: 4s | regeneration: 1s'
    if (id === 'multiplayer-status') element.textContent = 'Connected to multiplayer server (overworld)'
  }
  return [
    '[data-mx-ui="hud"]', '[data-mx-ui="time-cue"]', '[data-mx-ui="vitals"]', '[data-mx-ui="experience"]', '[data-mx-ui="hotbar"]',
    '[data-mx-ui="crosshair"]', '[data-mx-ui="goal-tracker"]', '#session-onboarding [data-mx-ui="onboarding"]', '#session-onboarding',
    '#session-onboarding [data-session-action="show-controls"]', '.touch-movement', '.touch-actions', '.touch-menu-actions',
    '#projectile-hud', '#swimming-hud', '#status-effects-hud', '#multiplayer-status',
  ].map((selector) => {
    const element = document.querySelector(selector)
    if (element === null || element.getClientRects().length === 0) return ''
    const box = element.getBoundingClientRect()
    return `${selector}=${[box.left, box.top, box.right, box.bottom].map(Math.round).join(',')}`
  }).filter((line) => line !== '').join(' | ')
})

for (const touch of [false, true]) {
  test.describe(`probe touch=${String(touch)}`, () => {
    test.use({ hasTouch: touch })
    test('geometry', async ({ page }) => {
      await startGameSession(page)
      await expect(page.locator('[data-mx-ui="heart-row"] [data-mx-ui="icon"]').first()).toBeVisible()
      const sizes = [[1440, 900], [1280, 720], [844, 390], [800, 320], [736, 414], [667, 375], [640, 360], [600, 340], [568, 320], [480, 640], [390, 844], [320, 568]] as const
      for (const state of ['open', 'dismissed']) {
        if (state === 'dismissed') {
          await page.setViewportSize({ width: 1440, height: 900 })
          await page.locator('#session-onboarding [data-onboarding-action="PersistQuickControlsDismissal"]').click()
        }
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height })
          console.log(`PROBE ${String(width)}x${String(height)} ${state}: ${await dump(page)}`)
        }
      }
    })
  })
}
