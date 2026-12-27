import { expect, test, type Page } from '@playwright/test'

import { E2E_MULTIPLAYER_PORT } from '../playwright.config'
import { callQa } from './helpers/qa'
import { autoStartSessions } from './helpers/session'
import { createWorldFromTitle, openWorldList, playWorld, worldRow } from './helpers/title'

const title = (page: Page) => page.locator('[data-screen="S01"]')
const running = (page: Page) => expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

test('the first visit reaches world creation in one press, and Escape leads back', async ({ page }) => {
  await page.goto('/')
  await expect(title(page)).toHaveAttribute('data-screen-state', 'firstRun')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-screen="S02"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await openWorldList(page)
  await page.locator('[data-screen="S03"]').getByRole('button', { name: '新しいワールド', exact: true }).click()
  await expect(page.locator('[data-screen="S02"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-screen="S03"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(title(page)).toBeVisible()
})

test('the title continues the last world and warns after a session that was not closed', async ({ context, page }) => {
  await autoStartSessions(context)
  await page.goto('/')
  await createWorldFromTitle(page, { name: '続きの世界' })
  await page.waitForURL(/\?session=/u)
  await running(page)
  await callQa(page, 'persistence.flush')
  const sessionId = new URL(page.url()).searchParams.get('session') ?? ''

  const second = await context.newPage()
  await second.goto('/')
  await expect(title(second)).toHaveAttribute('data-screen-state', 'lockedElsewhere')
  await expect(title(second)).toContainText('続きの世界 は別のタブで開かれています')
  await openWorldList(second)
  await expect(worldRow(second, '続きの世界').getByRole('button', { name: '遊ぶ', exact: true })).toBeDisabled()

  // The world's own address is refused like its row, and the first tab keeps saving.
  await second.goto(`/?session=${encodeURIComponent(sessionId)}`)
  await expect(second).toHaveURL('/?loadError=world-in-use', { timeout: 15_000 })
  await expect(second.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')
  await expect(second.locator('#title-status')).toHaveText('別のタブで開かれています')
  await callQa(page, 'persistence.flush')
  await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')

  await page.close()
  await second.reload()
  await expect(title(second)).toHaveAttribute('data-screen-state', 'returningNeedsRecovery')
  await openWorldList(second)
  await playWorld(worldRow(second, '続きの世界'))
  await expect(second).toHaveURL(`/?session=${encodeURIComponent(sessionId)}`)
  await running(second)
  await second.keyboard.press('Escape')
  await second.getByTestId('save-quit-button').click()

  await expect(title(second)).toHaveAttribute('data-screen-state', 'returning')
  await second.getByTestId('btn-S01-primary').click()
  await expect(second).toHaveURL(`/?session=${encodeURIComponent(sessionId)}`)
  await running(second)
})

test('a server is joined by its address, and an unreachable one can be tried again', async ({ page }) => {
  await autoStartSessions(page)
  await page.goto('/')
  await title(page).getByRole('button', { name: 'マルチプレイ', exact: true }).click()
  const join = page.locator('[data-screen="S15"]')
  await join.getByTestId('input-S15-address').fill('127.0.0.1:59998')
  await join.getByTestId('input-S15-name').fill('Steve')
  await join.getByTestId('btn-S15-join').click()
  await expect(join).toHaveAttribute('data-screen-state', 'failed', { timeout: 15_000 })
  await expect(join.getByRole('alert')).toBeVisible()

  await join.getByTestId('input-S15-address').fill(`127.0.0.1:${String(E2E_MULTIPLAYER_PORT)}`)
  await join.getByTestId('btn-S15-join').click()
  await page.waitForURL(/\?session=mp--/u)
  await running(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'connected', { timeout: 30_000 })

  await callQa(page, 'persistence.flush')
  await page.goto('/')
  await title(page).getByRole('button', { name: 'マルチプレイ', exact: true }).click()
  await join.getByTestId('input-S15-address').fill('')
  await join.getByRole('button', { name: `127.0.0.1:${String(E2E_MULTIPLAYER_PORT)}`, exact: true }).click()
  await expect(join.getByTestId('input-S15-address')).toHaveValue(`127.0.0.1:${String(E2E_MULTIPLAYER_PORT)}`)
  await expect(join.getByTestId('btn-S15-join')).toBeEnabled()
  await join.getByRole('button', { name: 'キャンセル', exact: true }).click()
  await expect(title(page)).toBeVisible()
})

test('a world left before it was started keeps its play time from then on', async ({ context, page }) => {
  await page.goto('/')
  await createWorldFromTitle(page, { name: '始めていない世界' })
  await page.waitForURL(/\?session=/u)
  await expect(page.getByTestId('btn-S04-start')).toBeVisible({ timeout: 30_000 })
  await callQa(page, 'persistence.flush')

  const second = await context.newPage()
  await expect(async () => {
    await second.goto('/')
    await openWorldList(second)
    await expect(worldRow(second, '始めていない世界')).toContainText(' · プレイ ', { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
})

const fits = async (page: Page, screen: string): Promise<void> => {
  const root = page.locator(`[data-screen="${screen}"]`)
  await expect(root).toBeVisible()
  for (const button of await root.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => {
    const panel = await root.locator('> div:not([aria-hidden])').boundingBox()
    return panel === null ? Number.POSITIVE_INFINITY : panel.y + panel.height
  }, { message: `the ${screen} panel ends inside the screen` }).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0)
}

test('the world list tells how full the storage is and still fits a phone held sideways', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(StorageManager.prototype, {
      estimate: async () => ({ usage: 95_000_000_000, quota: 100_000_000_000 }),
      persisted: async () => false,
    })
  })
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto('/')
  await openWorldList(page)
  const list = page.locator('[data-screen="S03"]')
  await expect(list.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '95')
  await expect(list).toContainText('（95%）')
  await expect(list).toContainText('ブラウザが容量不足のときにセーブを消す可能性があります。')
  await fits(page, 'S03')
})

test('the title screens fit a phone held sideways', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto('/')
  await expect(title(page)).toBeVisible()
  await fits(page, 'S01')
  await title(page).getByRole('button', { name: 'マルチプレイ', exact: true }).click()
  await fits(page, 'S15')
  await page.keyboard.press('Escape')
  await openWorldList(page)
  await fits(page, 'S03')
  await page.keyboard.press('Escape')
  await title(page).getByTestId('btn-S01-primary').click()
  await fits(page, 'S02')
  await page.getByTestId('btn-S02-create').click()
  await expect(page.getByTestId('btn-S04-start')).toBeVisible({ timeout: 30_000 })
  await fits(page, 'S04')
})
