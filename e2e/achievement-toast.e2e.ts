import { expect, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../playwright.config'
import { test } from './catalog/cases/measured'
import { give } from './helpers/entity-stage'
import { waitForFrames } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test.use({ baseURL: E2E_DEBUG_BASE_URL })

const SESSION = 'achievement-toast'

const start = async (page: Page): Promise<void> => {
  await startGameSession(page, SESSION, 'peaceful')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
}

test('an advancement is announced once, for five seconds, and never again in that world', { tag: '@ledger:ux/fov-celebration' }, async ({ page }, testInfo) => {
  await start(page)
  const toasts = page.getByTestId('toast-advancement')
  await expect(toasts).toHaveCount(0)

  await give(page, 'crafting_table')
  const toast = page.getByRole('status', { name: '進捗を達成: 最初の一歩' })
  await expect(toast).toBeVisible()
  await expect(toasts).toHaveCount(1)
  const box = (await toast.boundingBox())!
  const { width } = page.viewportSize()!
  expect(box.x).toBeGreaterThan(width / 2)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  await testInfo.attach('advancement', { body: await page.screenshot(), contentType: 'image/png' })
  await expect(toast).toBeHidden({ timeout: 10_000 })

  await give(page, 'crafting_table')
  await waitForFrames(page, 10, 10_000)
  await expect(toast).toBeHidden()

  await callQa(page, 'persistence.flush')
  await start(page)
  const { inventory } = await callQa<{ readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string } | null> } }>(page, 'gameplay.snapshot')
  expect(inventory.slots.some((slot) => slot?.item === 'crafting_table')).toBe(true)
  await waitForFrames(page, 10, 10_000)
  // An expired toast keeps its slot, so this also sees one that came and went while the world loaded.
  await expect(toasts).toHaveCount(0)

  await give(page, 'diamond')
  await expect(page.getByRole('status', { name: '進捗を達成: ダイヤモンド！' })).toBeVisible()
})
