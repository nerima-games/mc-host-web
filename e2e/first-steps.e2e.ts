import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'
import { ONBOARDING_COMPLETED_KEY } from '../apps/web/onboarding-progress'

// Standard gamepad mapping.
const BACK = 8

const installGamepad = (page: Page): Promise<unknown> => page.addInitScript(() => {
  const pressed = new Set<number>()
  let connected = false
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => connected
      ? [{
          axes: [0, 0, 0, 0],
          connected: true,
          id: 'e2e-standard-gamepad',
          index: 0,
          mapping: 'standard',
          timestamp: performance.now(),
          buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: pressed.has(index), touched: pressed.has(index), value: pressed.has(index) ? 1 : 0 })),
        }]
      : [null],
  })
  Object.assign(window, {
    __E2E_PAD__: {
      connect: (next: boolean) => { connected = next },
      press: (index: number) => { pressed.add(index) },
    },
  })
})

const pad = (page: Page, call: 'connect' | 'press', argument: boolean | number): Promise<void> => page.evaluate(([method, value]) => {
  const controls = Reflect.get(window, '__E2E_PAD__') as Record<string, (input: unknown) => void>
  controls[method as string]?.(value)
}, [call, argument] as const)

const openGuide = async (page: Page, sessionId: string): Promise<void> => {
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 30_000 })
  await expect(page.locator('[data-mx-ui="S05"]')).toBeVisible()
}

const keyOf = (page: Page, action: string) => page.getByTestId(`row-S05-${action}`).locator('kbd')

test('the guide shows the buttons the host binds while a gamepad is connected', async ({ page }) => {
  await installGamepad(page)
  await openGuide(page, 'first-steps-gamepad')
  await expect(keyOf(page, 'inventory')).toHaveText('E')

  await pad(page, 'connect', true)
  await expect(keyOf(page, 'inventory')).toHaveText('Back')
  await expect(keyOf(page, 'mine')).toHaveText('RT')
  await expect(keyOf(page, 'pause')).toHaveText('Start')
  await expect(keyOf(page, 'look')).toHaveText(/Right stick|右スティック/u)
  await expect(keyOf(page, 'move')).toHaveText(/Left stick|左スティック/u)
  await expect(page.getByTestId('row-S05-move').locator('strong + span')).toContainText(/\bA\b/u)

  await expect(page.getByTestId('row-S05-look').locator('strong + span')).toHaveText(/Tilt|倒す/u)
  await expect(page.getByTestId('row-S05-mine').locator('strong + span')).toHaveText(/Hold RT|RT を押し続ける/u)

  await pad(page, 'connect', false)
  await expect(keyOf(page, 'inventory')).toHaveText('E')
  await expect(page.getByTestId('row-S05-look').locator('strong + span')).toHaveText(/mouse|マウス/u)
})

test.describe('with touch controls', () => {
  test.use({ hasTouch: true })

  test('a connected gamepad replaces the touch wording', async ({ page }) => {
    await installGamepad(page)
    await openGuide(page, 'first-steps-touch-gamepad')
    const howOf = (action: string) => page.getByTestId(`row-S05-${action}`).locator('strong + span')
    await expect(howOf('look')).toHaveText(/right half|右半分/u)

    await pad(page, 'connect', true)
    await expect(howOf('look')).toHaveText(/Tilt|倒す/u)
    await expect(howOf('mine')).toHaveText(/Hold RT|RT を押し続ける/u)
    await expect(howOf('move')).toHaveText(/Left stick|左スティック/u)

    await pad(page, 'connect', false)
    await expect(howOf('look')).toHaveText(/right half|右半分/u)
  })
})

test('the gamepad Back button opens the inventory and checks its row', async ({ page }) => {
  await installGamepad(page)
  await openGuide(page, 'first-steps-back')
  await pad(page, 'connect', true)
  await expect(keyOf(page, 'inventory')).toHaveText('Back')
  await expect(page.locator('#inventory-root')).toBeHidden()

  await pad(page, 'press', BACK)
  await expect(page.locator('#inventory-root')).toBeVisible()
  await expect(page.getByTestId('row-S05-inventory')).toHaveAttribute('aria-checked', 'true')
})

test('an unreadable guide completion value is reported', async ({ page }) => {
  await page.addInitScript((key) => { localStorage.setItem(key, 'yes') }, ONBOARDING_COMPLETED_KEY)
  await openGuide(page, 'first-steps-invalid')
  await expect(page.locator('#session-onboarding').getByText('Controls preferences could not be loaded.')).toBeVisible()
})

test('the guide does not offer How to Play while the game has no such screen', async ({ page }) => {
  await openGuide(page, 'first-steps-footer')
  const footer = page.locator('[data-mx-ui="S05"] > p:last-child')
  await expect(footer).toContainText('F1')
  await expect(footer).not.toContainText(/Press H|H で/u)
})

test('F1 hides the HUD and the guide, and shows them again', async ({ page }) => {
  await openGuide(page, 'first-steps-f1')
  const shown = [page.locator('[data-mx-ui="hotbar"]'), page.locator('[data-mx-ui="S05"]')]
  for (const element of shown) await expect(element).toBeVisible()
  await page.locator('#game-canvas').focus()
  await page.keyboard.press('F1')
  for (const element of shown) await expect(element).toBeHidden()
  await page.keyboard.press('F1')
  for (const element of shown) await expect(element).toBeVisible()
})
