import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('records WebKit startup duration without changing the recovery test', async ({ page }) => {
  test.setTimeout(120_000)
  const started = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      (async () => {
        await startGameSession(page, `journal-boot-${test.info().repeatEachIndex}`)
        await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 30_000 })
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error('Startup exceeded 30 seconds')) }, 30_000) }),
    ])
    console.log(JSON.stringify({ elapsedMs: performance.now() - started, reachedRunning: true }))
  } catch (error) {
    console.log(JSON.stringify({ elapsedMs: performance.now() - started, reachedRunning: false }))
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
})
