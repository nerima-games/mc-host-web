import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { titleSettingsButton } from './helpers/title'

test.use({ baseURL: E2E_PERF_DEBUG_BASE_URL })
// A retry would take the CI shard past its job limit and lose every other result in it.
test.describe.configure({ retries: 0 })

const RENDER_DISTANCE = 5
const RESIDENT_CHUNKS = (RENDER_DISTANCE * 2 + 1) ** 2
const CHUNKS_PER_STEP = RENDER_DISTANCE * 2 + 1
const CHUNK_BLOCKS = 16
const STEPS = 60
const MINIMUM_VISITED_CHUNKS = 600
const HEAP_GROWTH_LIMIT = 1.5
const OBSIDIAN_BLOCK_ID = 40
const SESSION_ID = 'save-forward'

type Snapshot = {
  readonly target: { readonly block: number | null }
  readonly persistence: { readonly knownChunks: number }
}

const canvasNumber = async (page: Page, name: string): Promise<number> =>
  Number(await page.locator('#game-canvas').getAttribute(name))

const waitForResidents = async (page: Page): Promise<void> => {
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-stream-radius', String(RENDER_DISTANCE), { timeout: 120_000 })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-chunks-meshed', String(RESIDENT_CHUNKS), { timeout: 300_000 })
}

/** Heap objects plus typed-array backing stores; `usedJSHeapSize` leaves the latter out. */
const retainedBytes = async (client: CDPSession): Promise<number> => {
  await client.send('HeapProfiler.collectGarbage')
  const usage = await client.send('Runtime.getHeapUsage')
  return usage.usedSize + usage.backingStorageSize
}

const teleport = (page: Page, dx: number): Promise<unknown> =>
  page.evaluate(async (distance) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ readonly _tag: string }>
    }
    const result = await qa.dispatch('perf.debug', 'teleport', { dx: distance, dz: 0 })
    if (result._tag !== 'Success') throw new Error(`teleport failed: ${JSON.stringify(result)}`)
  }, dx)

test('moving into new chunks keeps the heap bounded and keeps edits', async ({ page }) => {
  test.setTimeout(12 * 60_000)
  const saveFailures: Array<string> = []
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('session persistence failed')) saveFailures.push(message.text())
  })

  await page.goto('/')
  await titleSettingsButton(page).click()
  await page.locator('[data-render-distance]').fill(String(RENDER_DISTANCE))
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await startGameSession(page, SESSION_ID)
  await waitForResidents(page)
  await callQa(page, 'gameplay.setPose', OBSIDIAN_BLOCK_ID)
  await callQa(page, 'persistence.flush')

  const client = await page.context().newCDPSession(page)
  const before = await retainedBytes(client)
  const knownBefore = (await callQa<Snapshot>(page, 'gameplay.snapshot')).persistence.knownChunks

  for (let step = 0; step < STEPS; step += 1) {
    const streamedIn = await canvasNumber(page, 'data-chunks-streamed-in')
    await teleport(page, CHUNK_BLOCKS)
    await expect.poll(() => canvasNumber(page, 'data-chunks-streamed-in'), { timeout: 120_000 })
      .toBeGreaterThanOrEqual(streamedIn + CHUNKS_PER_STEP)
    // Leaves the growth in the log when a run times out before the final reading.
    if ((step + 1) % 10 === 0) console.log(JSON.stringify({ step: step + 1, before, now: await retainedBytes(client) }))
  }
  await callQa(page, 'persistence.flush')
  const after = await retainedBytes(client)
  const visited = (await callQa<Snapshot>(page, 'gameplay.snapshot')).persistence.knownChunks - knownBefore

  console.log(JSON.stringify({ before, after, ratio: after / before, visited, saveFailures: saveFailures.length }))
  expect(visited).toBeGreaterThanOrEqual(MINIMUM_VISITED_CHUNKS)
  expect(saveFailures).toEqual([])
  expect(after / before).toBeLessThanOrEqual(HEAP_GROWTH_LIMIT)

  const streamedIn = await canvasNumber(page, 'data-chunks-streamed-in')
  await teleport(page, -CHUNK_BLOCKS * STEPS)
  await expect.poll(() => canvasNumber(page, 'data-chunks-streamed-in'), { timeout: 300_000 })
    .toBeGreaterThanOrEqual(streamedIn + RESIDENT_CHUNKS)
  expect((await callQa<Snapshot>(page, 'gameplay.snapshot')).target.block).toBe(OBSIDIAN_BLOCK_ID)

  await callQa(page, 'persistence.flush')
  await page.reload()
  await waitForResidents(page)
  expect((await callQa<Snapshot>(page, 'gameplay.snapshot')).target.block).toBe(OBSIDIAN_BLOCK_ID)
  expect(saveFailures).toEqual([])
})
