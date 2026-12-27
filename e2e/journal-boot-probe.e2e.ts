import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('records WebKit startup duration without changing the recovery test', async ({ page }) => {
  test.setTimeout(120_000)
  const started = Date.now()
  await startGameSession(page, `journal-boot-${test.info().repeatEachIndex}`)
  try {
    await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 30_000 })
    console.log(JSON.stringify({ elapsedMs: Date.now() - started, reachedRunning: true }))
  } catch (error) {
    console.log(JSON.stringify({ elapsedMs: Date.now() - started, reachedRunning: false }))
    throw error
  }
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
})
