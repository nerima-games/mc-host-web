import { expect, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../playwright.config'
import { test } from './catalog/cases/measured'
import { give } from './helpers/entity-stage'
import { waitForFrames } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test.use({ baseURL: E2E_DEBUG_BASE_URL })

const start = async (page: Page, session: string): Promise<void> => {
  await startGameSession(page, session, 'peaceful')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
}

test('an advancement is announced once, for five seconds, and never again in that world', { tag: '@ledger:ux/fov-celebration' }, async ({ page }, testInfo) => {
  await start(page, 'achievement-toast')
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
  await start(page, 'achievement-toast')
  const { inventory } = await callQa<{ readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string } | null> } }>(page, 'gameplay.snapshot')
  expect(inventory.slots.some((slot) => slot?.item === 'crafting_table')).toBe(true)
  await waitForFrames(page, 10, 10_000)
  // An expired toast keeps its slot, so this also sees one that came and went while the world loaded.
  await expect(toasts).toHaveCount(0)

  await give(page, 'diamond')
  await expect(page.getByRole('status', { name: '進捗を達成: ダイヤモンド！' })).toBeVisible()
})

test('a burst of four advancements is announced without losing the fourth', async ({ page }) => {
  await start(page, 'achievement-toast-burst')
  await page.evaluate(async () => {
    const qa = window.__NERIMA_GAMES_QA__
    if (qa === undefined) throw new Error('missing QA transport')
    const items = ['crafting_table', 'cobblestone', 'stone_pickaxe', 'diamond']
    const results = await Promise.all(items.map((item) => qa.dispatch('world.debug', 'give', { item, count: 1 })))
    for (const result of results) if (result._tag !== 'Success') throw new Error(`give: ${JSON.stringify(result.error)}`)
  })
  const first = ['最初の一歩', '石器時代', '道具を強化しよう']
  for (const title of first) await expect(page.getByRole('status', { name: `進捗を達成: ${title}` })).toBeVisible()
  const diamond = page.getByRole('status', { name: '進捗を達成: ダイヤモンド！' })
  await expect(diamond).toBeHidden()
  await expect(diamond).toBeVisible({ timeout: 10_000 })
  await expect(diamond).toBeHidden({ timeout: 10_000 })
})

test('every fifth level is announced as it is reached, and not when its world loads', { tag: '@ledger:ux/fov-celebration' }, async ({ page }, testInfo) => {
  const grant = (amount: number): Promise<void> => page.evaluate(async (input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', 'grantExperience', { amount: input })
    if (result._tag !== 'Success') throw new Error(`grantExperience: ${JSON.stringify(result.error)}`)
  }, amount)
  const toasts = page.getByTestId('toast-levelUp')
  await start(page, 'level-up-toast')

  // 40 points make level 4, 55 level 5, and 72 level 6.
  await grant(40)
  await waitForFrames(page, 10, 10_000)
  await expect(toasts).toHaveCount(0)
  await grant(32)
  const toast = page.getByRole('status', { name: 'レベル 5 になりました' })
  await expect(toast).toBeVisible()
  await expect(toasts).toHaveCount(1)
  await testInfo.attach('level up', { body: await page.screenshot(), contentType: 'image/png' })
  await expect(toast).toBeHidden({ timeout: 10_000 })

  await callQa(page, 'persistence.flush')
  await start(page, 'level-up-toast')
  const { vitals } = await callQa<{ readonly vitals: { readonly totalExperience: number } }>(page, 'gameplay.snapshot')
  expect(vitals.totalExperience).toBe(72)
  await waitForFrames(page, 10, 10_000)
  await expect(toasts).toHaveCount(0)
})
