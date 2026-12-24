import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'

import { clearDatabase } from './helpers/database'
import { callQa } from './helpers/qa'
import { lockOnCanvas, startWorld, useTargetedBlock as useBlockAt } from './helpers/screens'
import { startGameSession } from './helpers/session'
import { finishDragon, joinThrough } from './screens/catalog/lane-b'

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
  await expect(page.getByTestId('toast-spawnSet')).toHaveCount(0)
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
  // innerText leaves out the slot's hidden button, which only a screenshot notification shows.
  await expect(page.getByTestId('toast-spawnSet')).toHaveText('リスポーン地点を設定しました', { useInnerText: true })
  await expect(page.getByTestId('veil-S18')).toBeHidden()
  await expect(page.locator('body')).toHaveAttribute('data-sleeping-players', '0')
})

test.describe('touch controls under a session overlay', () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } })

  // Left of the look surface and above the movement pad.
  const CLEAR_OF_CONTROLS = { x: 300, y: 180 }

  test('leave the sleep screen uncovered and return on waking', async ({ page }) => {
    await startWorld(page)
    const controls = page.getByTestId('touch-controls')
    await expect(controls).toBeVisible()
    await callQa(page, 'gameplay.setPose', BED_BLOCK_ID)
    await callQa(page, 'gameplay.setWeather')
    await lockOnCanvas(page, CLEAR_OF_CONTROLS)
    await useBlockAt(page, CLEAR_OF_CONTROLS)

    const overlay = page.locator('[data-screen="S18"][data-screen-state="sleeping"]')
    await expect(overlay).toBeVisible()
    await expect(controls).toBeHidden()
    await overlay.getByTestId('btn-S18-wake').click()
    await expect(controls).toBeVisible()
  })

  test('leave the ending uncovered', async ({ page }) => {
    await finishDragon(page, undefined, CLEAR_OF_CONTROLS)

    await expect(page.locator('[data-screen="S26"][data-screen-state="default"]')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('touch-controls')).toBeHidden()
  })

  test('leave the disconnect dialog uncovered, over no empty chat log', async ({ page }) => {
    let connection: WebSocketRoute | undefined
    await joinThrough(page, 'touch-lost', (socket) => {
      socket.connectToServer()
      connection = socket
    })
    const controls = page.getByTestId('touch-controls')
    await expect(controls).toBeVisible()
    await expect(page.locator('#multiplayer-chat-log')).toBeHidden()
    await connection?.close()

    await expect(page.locator('[data-screen="S19"][data-screen-state="disconnected"]')).toBeVisible()
    await expect(controls).toBeHidden()
  })
})
