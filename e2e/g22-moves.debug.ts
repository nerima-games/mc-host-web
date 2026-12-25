import { test, type Page } from '@playwright/test'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test.use({
  baseURL: E2E_PERF_DEBUG_BASE_URL,
  channel: [async ({ browserName }, use) => { await use(browserName === 'chromium' ? 'chromium' : undefined) }, { scope: 'worker' }],
})

const say = (label: string, value: unknown): void => { console.log(`CAUSE ${test.info().project.name} ${label} ${JSON.stringify(value)}`) }

const view = async (page: Page): Promise<unknown> => {
  const { pose } = await callQa<{ pose: unknown }>(page, 'gameplay.snapshot')
  return pose
}

test('what each mouse move reports while the pointer is locked', async ({ page }) => {
  test.setTimeout(6 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas', undefined, { timeout: 60_000 })
  await page.evaluate(() => {
    const seen: Array<ReadonlyArray<number>> = []
    ;(window as unknown as { __moves: typeof seen }).__moves = seen
    document.addEventListener('mousemove', ({ movementX, movementY, clientX, clientY }) => { seen.push([movementX, movementY, clientX, clientY]) }, true)
  })
  const path = [[640, 360], [660, 360], [680, 360], [700, 360], [700, 360], [640, 360], [640, 260], [640, 360], [740, 360], [640, 360]] as const
  say('view before', await view(page))
  for (const [x, y] of path) {
    await page.mouse.move(x, y)
    await page.waitForTimeout(500)
    say(`moved to ${x},${y}`, await page.evaluate(() => (window as unknown as { __moves: Array<unknown> }).__moves.splice(0)))
  }
  say('view after', await view(page))
})
