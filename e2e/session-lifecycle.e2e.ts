import { expect } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa } from './helpers/qa'
import { autoStartSessions } from './helpers/session'

const CATALOG_TAGS = catalogTags('session-lifecycle')

test('returns to the title screen when the requested saved world is missing', { tag: CATALOG_TAGS }, async ({ page }) => {
  await page.goto('/?session=missing-e2e-session')

  await expect(page).toHaveURL('/?loadError=missing-session')
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')
  await expect(page.locator('#title-status')).toHaveText(
    'The requested saved world could not be found.',
  )
})

test('creates, saves, and reloads a session from the title screen', { tag: CATALOG_TAGS.concat('@ledger:survival/save-load', '@ledger:ux/pause-settings-savequit') }, async ({ page }) => {
  await autoStartSessions(page)
  await page.goto('/')
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')

  await page.locator('[data-menu-entry="single-player"]').click()
  await page.locator('[data-menu-action="new-world"]').click()
  await page.locator('[data-mx-ui="menu-world-name"]').fill('E2E Lifecycle')
  await page.locator('[data-menu-action="confirm"]').click()

  await expect(page.getByTestId('game-shell')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The URL stops being a creation URL once the first save exists.
  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(/\?session=e2e-lifecycle-[^&]+$/u)
  const sessionId = new URL(page.url()).searchParams.get('session')
  expect(sessionId).not.toBeNull()

  const initialSnapshot = await callQa<{
    readonly inventory: { readonly slots: ReadonlyArray<unknown> }
  }>(page, 'gameplay.snapshot')
  const initialInventory = initialSnapshot.inventory.slots
  expect(initialInventory).toHaveLength(36)
  expect(initialInventory?.every((slot) => slot === null)).toBe(true)

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await page.getByTestId('save-quit-button').click()

  await expect(page).toHaveURL('/')
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await page.locator('[data-menu-entry="single-player"]').click()

  const savedSession = page.locator(
    `[data-mx-ui="menu-world-row"][data-session-id="${sessionId}"]`,
  )
  await expect(savedSession).toHaveAttribute('data-session-id', sessionId ?? '')
  await expect(savedSession).toContainText('E2E Lifecycle')

  const conflictingCreate = new URLSearchParams({
    session: sessionId ?? '',
    create: '1',
    name: 'Replacement Name',
    mode: 'survival',
  })
  await page.goto(`/?${conflictingCreate.toString()}`)
  await expect(page.getByTestId('game-shell')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page).toHaveURL(`/?session=${encodeURIComponent(sessionId ?? '')}`)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await page.getByTestId('save-quit-button').click()
  await page.locator('[data-menu-entry="single-player"]').click()
  await expect(savedSession).toContainText('E2E Lifecycle')
  await expect(savedSession).not.toContainText('Replacement Name')
  await savedSession.click()

  await expect(page).toHaveURL(`/?session=${encodeURIComponent(sessionId ?? '')}`)
  await expect(page.getByTestId('game-shell')).toBeVisible()
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-source', 'persisted')
})
