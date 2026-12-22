import { expect, test } from '@playwright/test'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test('observes the current music scene without changing game state', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect.poll(() => callQa<string | null>(page, 'audio.scene')).toMatch(/^(day|night|cave|underwater|nether|end|creative|combat|title)$/)
  const count = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands)
  expect(count).toBe(0)
})
