import { test, type Page } from '@playwright/test'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test.use({
  baseURL: E2E_PERF_DEBUG_BASE_URL,
  channel: [async ({ browserName }, use) => { await use(browserName === 'chromium' ? 'chromium' : undefined) }, { scope: 'worker' }],
})

type Point = readonly [number, number]
type Pace = 'ms25' | 'ms100' | 'frame'

const say = (label: string, value: unknown): void => { console.log(`CAUSE ${test.info().project.name} ${label} ${JSON.stringify(value)}`) }

const STEPS = 40
/** There and back between two points, in even steps. */
const thereAndBack = ([ax, ay]: Point, [bx, by]: Point): ReadonlyArray<Point> => {
  const there = Array.from({ length: STEPS }, (_, index): Point => [ax + (bx - ax) * (index + 1) / STEPS, ay + (by - ay) * (index + 1) / STEPS])
  return [...there, ...there.slice(0, -1).reverse(), [ax, ay]]
}

const PATHS: Readonly<Record<string, ReadonlyArray<Point>>> = {
  'inside, sideways': thereAndBack([640, 360], [1200, 360]),
  'inside, up': thereAndBack([640, 360], [640, 60]),
  'outside, sideways': thereAndBack([640, 360], [3496, 360]),
  'outside, up': thereAndBack([640, 360], [640, -76]),
  'outside, down': thereAndBack([640, 360], [640, 796]),
}

const run = async (page: Page, path: ReadonlyArray<Point>, pace: Pace): Promise<unknown> => {
  await page.mouse.move(640, 360)
  await page.waitForTimeout(1_000)
  await page.evaluate(() => { (window as unknown as { __moves: Array<unknown> }).__moves.length = 0 })
  for (const [x, y] of path) {
    await page.mouse.move(x, y)
    await (pace === 'frame'
      ? page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) }))
      : page.waitForTimeout(pace === 'ms25' ? 25 : 100))
  }
  await page.waitForTimeout(1_000)
  const moves = await page.evaluate(() => (window as unknown as { __moves: Array<[number, number]> }).__moves.splice(0))
  const { pose } = await callQa<{ pose: { yawRadians: number; pitchRadians: number } }>(page, 'gameplay.snapshot')
  return {
    sent: path.length,
    seen: moves.length,
    sumX: moves.reduce((sum, [x]) => sum + x, 0),
    sumY: moves.reduce((sum, [, y]) => sum + y, 0),
    yaw: pose.yawRadians,
    pitch: pose.pitchRadians,
    first: moves.slice(0, 12),
    middle: moves.slice(36, 48),
  }
}

test('how the pace and the edge of the window change locked mouse moves', async ({ page }) => {
  test.setTimeout(10 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas', undefined, { timeout: 60_000 })
  await page.evaluate(() => {
    const seen: Array<[number, number]> = []
    ;(window as unknown as { __moves: typeof seen }).__moves = seen
    document.addEventListener('mousemove', ({ movementX, movementY }) => { seen.push([movementX, movementY]) }, true)
  })
  for (const pace of ['ms25', 'ms100', 'frame'] as const) {
    for (const [name, path] of Object.entries(PATHS)) say(`${pace} | ${name}`, await run(page, path, pace))
  }
})
