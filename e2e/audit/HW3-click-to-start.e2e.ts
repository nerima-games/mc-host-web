import { expect, test } from '@playwright/test'

import { escapePointerLock } from '../drivers/input'
import { callQa } from '../helpers/qa'

test('a click starts the session with the pointer, and losing the pointer pauses it', { tag: '@audit:HW3/click-to-start' }, async ({ page }, testInfo) => {
  const lockedToCanvas = () => page.evaluate(() => document.pointerLockElement === document.querySelector('#game-canvas'))
  const elapsed = async (): Promise<number> =>
    (await callQa<{ environmentalContact: { simulationElapsedSecs: number } }>(page, 'gameplay.snapshot')).environmentalContact.simulationElapsedSecs

  await page.goto('/?session=audit-click-to-start&create=1&name=audit-click-to-start&mode=survival')
  const start = page.getByTestId('btn-S04-start')
  await expect(start).toBeVisible({ timeout: 30_000 })
  await expect(start).toHaveText('クリックして開始')
  await expect(start).toBeFocused()
  expect(await lockedToCanvas()).toBe(false)
  const waiting = await elapsed()
  await page.waitForTimeout(1_000)
  expect(await elapsed()).toBe(waiting)

  await start.click()
  await expect(page.locator('[data-screen="S04"]')).toHaveCount(0)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect.poll(lockedToCanvas).toBe(true)
  await expect(page.locator('body')).not.toHaveAttribute('data-session-paused', 'true')
  await expect.poll(elapsed).toBeGreaterThan(waiting)

  await escapePointerLock(page)
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  expect(changes).toBe(0)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})
