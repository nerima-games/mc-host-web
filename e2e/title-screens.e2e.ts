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
})
