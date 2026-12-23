import { expect, test, type Page } from '@playwright/test'

import { clearDatabase } from './helpers/database'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

const BED_BLOCK_ID = 112

type SleepSnapshot = {
  readonly weather: { readonly weather: string }
  readonly target: { readonly block: number | null }
}

const useTargetedBlock = async (page: Page): Promise<void> => {
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => gameCanvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await canvas.click({ button: 'right' })
}

const startBesideBed = async (page: Page, sessionId: string): Promise<void> => {
  await clearDatabase(page)
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const setup = await callQa<SleepSnapshot>(page, 'gameplay.setPose', BED_BLOCK_ID)
  expect(setup.target.block).toBe(BED_BLOCK_ID)
}

test('waking up early closes the sleep screen without skipping to morning', async ({ page }) => {
  await startBesideBed(page, 'sleep-overlay-wake-e2e')
  const stormy = await callQa<SleepSnapshot>(page, 'gameplay.setWeather')
  expect(stormy.weather.weather).not.toBe('clear')
  await useTargetedBlock(page)

  const overlay = page.locator('[data-screen="S18"][data-screen-state="sleeping"]')
  await expect(overlay).toBeVisible()
  await expect(overlay.getByRole('progressbar')).toBeVisible()
  await overlay.getByTestId('btn-S18-wake').click()

  await expect(overlay).toBeHidden()
  await expect(page.locator('body')).toHaveAttribute('data-sleeping-players', '0')
  const awake = await callQa<SleepSnapshot>(page, 'gameplay.snapshot')
  expect(awake.weather.weather).toBe(stormy.weather.weather)
})

test('a bed refused by day gives the reason and opens no overlay', async ({ page }) => {
  await startBesideBed(page, 'sleep-overlay-blocked-e2e')
  await useTargetedBlock(page)

  await expect(page.locator('[data-screen="S18"][data-screen-state="blocked"]')).toBeVisible()
  await expect(page.getByTestId('toast-S18')).toHaveText('夜か雷雨のときだけ眠れます')
  await expect(page.getByTestId('veil-S18')).toBeHidden()
  await expect(page.locator('body')).toHaveAttribute('data-sleeping-players', '0')
})
