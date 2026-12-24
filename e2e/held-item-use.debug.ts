import { expect, type Page } from '@playwright/test'

import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type Snapshot = {
  readonly fall: { readonly grounded: boolean }
  readonly vitals: { readonly hungerPoints: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly farming: {
    readonly cropStage: 'empty' | 'growing' | 'mature'
    readonly cropBlock: number | null
    readonly soilBlock: number | null
    readonly crops: ReadonlyArray<{ readonly growthSecs: number }>
  }
}

const AIR = 0
const FARMLAND = 49
const SOIL = { x: 8, y: 63, z: 8 }

const debug = <A>(page: Page, operation: string, input: unknown): Promise<A> => page.evaluate(async ([name, value]) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
  }
  const result = await qa.dispatch('world.debug', name as string, value)
  if (result._tag === 'Failure') throw new Error(`world.debug.${String(name)}: ${JSON.stringify(result.error)}`)
  return result.value
}, [operation, input] as const) as Promise<A>

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')

const count = async (page: Page, item: string): Promise<number> =>
  (await snapshot(page)).inventory.slots.reduce((total, stack) => total + (stack?.item === item ? stack.count : 0), 0)

const select = async (page: Page, item: string): Promise<void> => {
  const index = (await snapshot(page)).inventory.slots.findIndex((stack) => stack?.item === item)
  expect(index, `${item} is in the hotbar`).toBeGreaterThanOrEqual(0)
  expect(index, `${item} is in the hotbar`).toBeLessThan(9)
  await page.keyboard.press(`Digit${String(index + 1)}`)
}

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const rightClick = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(100)
  await page.mouse.up({ button: 'right' })
}

/** The fixture pose looks straight down, so an animal spawned in the player's own cell is under the crosshair. */
const penAnimalAtFeet = async (page: Page, kind: string): Promise<void> => {
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (current) => current.fall.grounded,
    { description: 'player stands on the pen floor' },
  )
  for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]] as const) {
    // Two high: an animal sharing the player's cell climbs a one-block wall and leaves the crosshair.
    for (const y of [64, 65]) await debug(page, 'setBlock', { block: 'stone', x, y, z })
  }
  await debug(page, 'spawn', { kind, x: 0, y: 0, z: 0 })
}

test('a right click feeds a cow and shears a sheep', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await debug(page, 'give', { item: 'wheat', count: 2 })
  await grantPointerLock(page)

  await penAnimalAtFeet(page, 'cow')
  await select(page, 'wheat')
  await rightClick(page)
  await expect.poll(() => count(page, 'wheat')).toBe(1)

  await startGameSession(page, 'shearing')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await debug(page, 'give', { item: 'shears', count: 1 })
  await grantPointerLock(page)
  await penAnimalAtFeet(page, 'sheep')
  await select(page, 'shears')
  await rightClick(page)
  await expect.poll(() => count(page, 'wool')).toBeGreaterThan(0)
})

test('food an animal will not take is eaten instead', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await debug(page, 'give', { item: 'carrot', count: 3 })
  await grantPointerLock(page)
  await penAnimalAtFeet(page, 'pig')
  await select(page, 'carrot')
  await rightClick(page)
  await expect.poll(() => count(page, 'carrot')).toBe(2)

  await debug(page, 'setVitals', { health: 20, hunger: 10, oxygen: 15 })
  // The pig is now in love, so a second carrot goes to the hungry player.
  await page.mouse.down({ button: 'right' })
  await expect.poll(() => count(page, 'carrot')).toBe(1)
  await page.mouse.up({ button: 'right' })
  expect((await snapshot(page)).vitals.hungerPoints).toBeGreaterThan(10)
})

test('tills, plants, grows with bone meal, and harvests', { tag: '@ledger:worldgen/trees-farming' }, async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedFarmingEncounter')
  await grantPointerLock(page)
  const farming = async () => (await snapshot(page)).farming
  const harvest = async () => {
    await expect.poll(async () => (await farming()).cropStage).toBe('mature')
    await page.mouse.down({ button: 'left' })
    await expect.poll(async () => (await farming()).cropBlock).toBe(AIR)
    await page.mouse.up({ button: 'left' })
  }
  // The fixture's crop is a moment from maturity; clearing it leaves a bare plot to work from dirt.
  await harvest()
  await debug(page, 'setBlock', { block: 'dirt', ...SOIL })
  await debug(page, 'give', { item: 'wooden_hoe', count: 1 })
  await debug(page, 'give', { item: 'bone_meal', count: 64 })

  await select(page, 'wooden_hoe')
  await rightClick(page)
  await expect.poll(async () => (await farming()).soilBlock).toBe(FARMLAND)

  await select(page, 'potato')
  await rightClick(page)
  await expect.poll(async () => (await farming()).cropStage).toBe('growing')

  await select(page, 'bone_meal')
  const planted = (await farming()).crops[0]!.growthSecs
  await rightClick(page)
  await expect.poll(() => count(page, 'bone_meal')).toBe(63)
  expect((await farming()).crops[0]!.growthSecs).toBeGreaterThan(planted + 1)
  for (let used = 1; used < 64 && (await farming()).cropStage !== 'mature'; used += 1) {
    await rightClick(page)
    await expect.poll(() => count(page, 'bone_meal')).toBe(63 - used)
  }

  const potatoes = await count(page, 'potato')
  await select(page, 'potato')
  await harvest()
  await expect.poll(() => count(page, 'potato')).toBeGreaterThan(potatoes)
})
