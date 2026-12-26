import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'
import { reloadWithCompletedOnboarding } from './helpers/screens'

type Size = { readonly width: number; readonly height: number }

const HUD = [
  '[data-mx-ui="heart-row"] [data-mx-ui="icon"]',
  '[data-mx-ui="shank-row"] [data-mx-ui="icon"]',
  '[data-mx-ui="time-cue"]',
  '[data-mx-ui="experience"]',
  '[data-mx-ui="hotbar"]',
  '#swimming-hud',
  '[data-mx-ui="crosshair"]',
  '#session-onboarding [data-mx-ui="onboarding"]',
  '[data-mx-ui="S05"]',
  '#session-onboarding [data-session-action="show-controls"]',
  '.touch-control',
].join(', ')

/** What the goal panel covers, or how far it leaves the viewport, in CSS pixels. */
const collisions = (page: Page): Promise<ReadonlyArray<string>> => page.evaluate((selector) => {
  const panel = document.querySelector('[data-mx-ui="goal-tracker"]')
  if (panel === null) throw new Error('missing goal panel')
  if (panel.getClientRects().length === 0) return []
  const goal = panel.getBoundingClientRect()
  const found: Array<string> = []
  if (goal.left < 0 || goal.top < 0 || goal.right > window.innerWidth || goal.bottom > window.innerHeight) {
    found.push(`outside viewport: ${[goal.left, goal.top, goal.right, goal.bottom].map(Math.round).join(',')}`)
  }
  for (const element of document.querySelectorAll(selector)) {
    if (element.getClientRects().length === 0 || getComputedStyle(element).visibility === 'hidden') continue
    const other = element.getBoundingClientRect()
    const width = Math.min(goal.right, other.right) - Math.max(goal.left, other.left)
    const height = Math.min(goal.bottom, other.bottom) - Math.max(goal.top, other.top)
    if (width > 0 && height > 0) {
      const name = element.getAttribute('data-mx-ui') ?? element.getAttribute('data-touch-action') ?? element.getAttribute('data-session-action') ?? element.id
      found.push(`${name} ${String(Math.round(width))}x${String(Math.round(height))}`)
    }
  }
  return found
}, HUD)

const expectClearAt = async (page: Page, sizes: ReadonlyArray<Size>, state: string): Promise<void> => {
  for (const size of sizes) {
    await page.setViewportSize(size)
    expect.soft(await collisions(page), `${String(size.width)}x${String(size.height)}, ${state}`).toEqual([])
  }
}

const expectPanelClear = async (page: Page, sizes: ReadonlyArray<Size>): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const panel = page.locator('[data-mx-ui="goal-tracker"]')
  await expect(page.locator('[data-mx-ui="heart-row"] [data-mx-ui="icon"]').first()).toBeVisible()

  await expectClearAt(page, sizes, 'guide open')

  await page.setViewportSize({ width: 1440, height: 900 })
  await reloadWithCompletedOnboarding(page)
  for (const size of sizes) {
    await page.setViewportSize(size)
    await expect(panel, `${String(size.width)}x${String(size.height)}`).toBeVisible()
  }
  await expectClearAt(page, sizes, 'guide dismissed')
}

test('the goal panel stays clear of the HUD and the control guide', async ({ page }) => {
  await expectPanelClear(page, [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 800, height: 320 },
    { width: 568, height: 320 },
    { width: 320, height: 568 },
  ])
})

test.describe('with touch controls', () => {
  test.use({ hasTouch: true })

  test('the goal panel stays clear of the HUD, the control guide and the touch buttons', async ({ page }) => {
    await expectPanelClear(page, [
      { width: 844, height: 390 },
      { width: 736, height: 414 },
      { width: 667, height: 375 },
      { width: 640, height: 360 },
      { width: 600, height: 340 },
      { width: 568, height: 320 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ])
  })
})
