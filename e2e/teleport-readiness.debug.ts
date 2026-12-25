import { expect, type Page } from '@playwright/test'
import { CANVAS_CENTER_X, TURN_PIXELS } from '../perf/browser'
import { verifyConditions } from '../perf/conditions'
import { observeTeleport, readCatalog, readReadiness } from '../perf/observe'
import { lookUntilReady, offsetOf } from '../perf/scenarios'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { test } from './catalog/cases/measured'
import { startGameSession } from './helpers/session'
import { supplyWebKitMovement } from './helpers/webkit-movement'

// In Chromium, pointer lock needs the full browser, as in the real-input project. The other engines have no such channel.
test.use({
  baseURL: E2E_PERF_DEBUG_BASE_URL,
  channel: [async ({ browserName }, use) => { await use(browserName === 'chromium' ? 'chromium' : undefined) }, { scope: 'worker' }],
})

const DIRECTIONS = ['north', 'east', 'south', 'west'] as const
const TELEPORT_BLOCKS = 200
// Ends the wait for a ring that never completes; it is not the 5 s limit.
const RING_LIMIT_MS = 60_000
const CANVAS_CENTER_Y = 360
const TURN_STEPS = 40
// About 55 degrees above and below the level view.
const TILT_PIXELS = 436

/** Turns once level, once looking up and once looking down, reversing each time. */
const makeLookAround = (page: Page): (() => Promise<void>) => {
  const heights = [CANVAS_CENTER_Y, CANVAS_CENTER_Y - TILT_PIXELS, CANVAS_CENTER_Y + TILT_PIXELS]
  let turns = 0
  return async () => {
    const y = heights[turns % heights.length]!
    const forward = turns % 2 === 0
    turns += 1
    for (let step = 1; step <= TURN_STEPS; step += 1) {
      const travelled = TURN_PIXELS * step / TURN_STEPS
      await page.mouse.move(CANVAS_CENTER_X + (forward ? travelled : TURN_PIXELS - travelled), y)
      await page.waitForTimeout(25)
    }
  }
}

test('every column in view distance is ready after each 200-block teleport', {
  tag: ['@ledger:performance/teleport-readiness'],
}, async ({ page, browserName }, testInfo) => {
  test.setTimeout((DIRECTIONS.length + 2) * RING_LIMIT_MS)
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(`${error.name}: ${error.message}`))
  await supplyWebKitMovement(page, browserName)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const canvas = page.locator('#game-canvas')
  const distance = Number(await canvas.getAttribute('data-stream-radius'))
  expect(distance).toBeGreaterThan(0)
  await canvas.click()
  await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas')

  // A column is uploaded once all of it has been in view. A teleport keeps the height, so it can
  // end underground, where treetops on the hill above are outside a level view.
  const turn = makeLookAround(page)
  const ringReadyAt = (): Promise<number | undefined> => lookUntilReady({
    now: () => performance.now(),
    pause: () => page.waitForTimeout(100),
    ready: async () => (await readReadiness(page, distance)).ready,
    turn,
  }, performance.now() + RING_LIMIT_MS)
  expect(await ringReadyAt(), 'the ring around the start').toBeDefined()

  const catalog = await readCatalog(page)
  const seconds: number[] = []
  for (const direction of DIRECTIONS) {
    const teleport = await observeTeleport(page, offsetOf(direction, TELEPORT_BLOCKS))
    expect(verifyConditions({ catalog, start: null, teleports: [teleport], window: null }).teleport, JSON.stringify(teleport)).toBe('set')
    const readyAt = await ringReadyAt()
    expect(readyAt, `the ring after moving ${direction}`).toBeDefined()
    seconds.push((readyAt! - teleport.sentAt) / 1_000)
  }

  // The time is recorded, not judged: DoD-5 owns the 5 s limit and measures it on a GPU.
  testInfo.annotations.push({ type: 'status-value', description: Math.max(...seconds).toFixed(1) })
  testInfo.annotations.push({ type: 'status-unit', description: 's, slowest of 4 moves (SwiftShader)' })
  expect(pageErrors).toEqual([])
})
