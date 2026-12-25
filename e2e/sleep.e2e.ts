import { expect, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('sleep')

const BED_BLOCK_ID = 112
const AIR_BLOCK_ID = 0
const DATABASE_NAME = 'tsumiki-lands'
const SAVE_STORE_NAME = 'saves'

type SleepSnapshot = {
  readonly dimension: string
  readonly weather: { readonly weather: string }
  readonly vitals: { readonly healthPoints: number }
  readonly target: { readonly position: Position; readonly block: number | null }
  readonly ignitionTarget: { readonly position: Position; readonly block: number | null }
  readonly bedExplosionProbe: { readonly block: number | null }
}

type Position = { readonly x: number; readonly y: number; readonly z: number }
type PersistedTime = { readonly ticks: number; readonly dayLengthTicks: number }

const useTargetedBlock = async (page: Page): Promise<void> => {
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await canvas.click({ button: 'right' })
}

const persistedTime = async (page: Page, sessionId: string): Promise<PersistedTime> => {
  await callQa(page, 'persistence.flush')
  return page.evaluate(async ({ databaseName, storeName, key }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName)
      request.addEventListener('success', () => resolve(request.result), { once: true })
      request.addEventListener('error', () => reject(request.error), { once: true })
    })
    try {
      const record = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction(storeName).objectStore(storeName).get(key)
        request.addEventListener('success', () => resolve(request.result), { once: true })
        request.addEventListener('error', () => reject(request.error), { once: true })
      }) as { readonly envelope?: { readonly payload?: { readonly state?: { readonly time?: PersistedTime } } } }
      const time = record.envelope?.payload?.state?.time
      if (time === undefined) throw new Error('persisted session is missing time state')
      return time
    } finally {
      database.close()
    }
  }, {
    databaseName: DATABASE_NAME,
    storeName: SAVE_STORE_NAME,
    key: `mc-compose/session/${encodeURIComponent(sessionId)}/head`,
  })
}

test('one player sleeps in a bed and advances to morning', { tag: CATALOG_TAGS.concat('@ledger:worldgen/sleep', '@ledger:survival/day-night') }, async ({ page }) => {
  const sessionId = 'sleep-single-player-e2e'
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  // Thunder makes sleep legal without a test-only clock mutation and is cleared
  // by the morning transition.
  const setup = await callQa<SleepSnapshot>(page, 'gameplay.setPose', BED_BLOCK_ID)
  expect(setup.target.block).toBe(BED_BLOCK_ID)
  await callQa<SleepSnapshot>(page, 'gameplay.setWeather')
  const timeBeforeSleep = await persistedTime(page, sessionId)
  await useTargetedBlock(page)

  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-sleep-result', 'accepted')
  await expect(body).toHaveAttribute('data-sleeping-players', '1')
  await expect(body).toHaveAttribute('data-sleep-required', '1')
  const overlay = page.locator('[data-screen="S18"][data-screen-state="sleeping"]')
  await expect(overlay).toBeVisible()

  // Sleeping fast-forwards simulated time to morning — a simulated-time-gated
  // transition, not an instant UI response — see waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => page.evaluate(() => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: document.body.getAttribute('data-sleep-result'),
    })),
    (result) => result === 'morning-skipped',
    { description: 'sleep fast-forward to morning' },
  )
  await expect(body).toHaveAttribute('data-sleeping-players', '0')
  await expect(overlay).toBeHidden()
  await expect.poll(async () => (await callQa<SleepSnapshot>(page, 'gameplay.snapshot')).weather.weather)
    .toBe('clear')
  const morning = await persistedTime(page, sessionId)
  expect(morning.ticks).not.toBe(timeBeforeSleep.ticks)
  expect(morning.ticks / morning.dayLengthTicks).toBeGreaterThanOrEqual(0.25)
  expect(morning.ticks / morning.dayLengthTicks).toBeLessThan(0.3)
})

test('using a bed in the Nether explodes it and damages the player', { tag: CATALOG_TAGS.concat('@ledger:worldgen/sleep') }, async ({ page }) => {
  await startGameSession(page, 'sleep-nether-explosion-e2e')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const before = await callQa<SleepSnapshot>(page, 'gameplay.seedBedExplosionEncounter')
  expect(before.dimension).toBe('nether')
  expect(before.ignitionTarget.block).toBe(AIR_BLOCK_ID)
  expect(before.bedExplosionProbe.block).not.toBeNull()
  expect(before.bedExplosionProbe.block).not.toBe(AIR_BLOCK_ID)

  // The first use only says the bed cannot be used here; the second goes through.
  await useTargetedBlock(page)
  await expect(page.locator('body')).toHaveAttribute('data-sleep-result', 'wrong-dimension')
  await expect(page.getByTestId('toast-S18')).toBeVisible()
  await useTargetedBlock(page)

  await expect(page.locator('body')).toHaveAttribute('data-sleep-result', 'exploded')
  await expect(page.locator('body')).toHaveAttribute(
    'data-bed-explosion-request',
    'nether:8,66,8',
  )
  // The explosion's block destruction and player damage settle over several
  // simulated frames, same as any other physics-driven outcome — see
  // waitForSimulationProgress. A bare expect.poll here defaults to
  // Playwright's 5s real-time budget for what is a simulation-gated wait.
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<SleepSnapshot>(page, 'gameplay.snapshot'),
    (current) => (
      current.bedExplosionProbe.block === AIR_BLOCK_ID
      && current.vitals.healthPoints < before.vitals.healthPoints
    ),
    { description: 'bed explosion settles (block destroyed, player damaged)' },
  )
})
