import { expect, test } from '@playwright/test'
import { startGameSession } from '../helpers/session'

test('hides development controls by default and permits the temporary multiplayer entry', { tag: '@audit:HW5/no-debug-chrome' }, async ({ page }, testInfo) => {
  await page.goto('/')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#multiplayer-join')).toBeHidden()
  await expect(page.locator('#multiplayer-join :is(input, select):visible')).toHaveCount(0)
  await expect(page.locator('#stage-order')).toHaveCount(0)
  await page.goto('/?multiplayer-dev=1')
  await expect(page.locator('#multiplayer-join')).toBeVisible()
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#stage-order')).toHaveCount(0)
  await expect(page.locator('#fps-counter')).toBeHidden()
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  expect(changes).toBe(0)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})
