import { expect, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../playwright.config'
import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { setBlock, travel } from './helpers/world'

test.use({ baseURL: E2E_DEBUG_BASE_URL })

type Animal = {
  readonly growthTicks: number
  readonly loveTicks: number
  readonly breedingCooldownTicks: number
  readonly sheared: boolean
}
type Ecosystem = { readonly _tag: string; readonly animal?: Animal }
type Snapshot = {
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: { readonly x: number }; readonly behaviour?: Ecosystem & { readonly behaviour?: Ecosystem } }>
}

const FLOOR = 64
const CENTRE = { x: 8, z: 8 }
// From a two-block pillar in the centre the player looks down into the one-cell pit on either side.
const LEFT = { x: 7, yawRadians: Math.PI / 2 }
const RIGHT = { x: 9, yawRadians: -Math.PI / 2 }
const LOOK_DOWN = -1.2

const command = (page: Page, operation: string, input: unknown): Promise<void> => page.evaluate(async ([name, value]) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
  }
  const result = await qa.dispatch('world.debug', name as string, value)
  if (result._tag !== 'Success') throw new Error(`world.debug.${String(name)}: ${JSON.stringify(result.error)}`)
}, [operation, input] as const)

// An animal carries no state until something first happens to it.
const UNTOUCHED: Animal = { growthTicks: 0, loveTicks: 0, breedingCooldownTicks: 0, sheared: false }

const sheepOf = ({ entities }: Snapshot): ReadonlyArray<{ readonly id: string; readonly x: number; readonly animal: Animal }> =>
  entities.flatMap(({ id, kind, feetPosition, behaviour }) =>
    kind === 'sheep' ? [{ id, x: feetPosition.x, animal: behaviour?.animal ?? behaviour?.behaviour?.animal ?? UNTOUCHED }] : [])

const countOf = ({ inventory }: Snapshot, item: string): number =>
  inventory.slots.reduce((total, stack) => total + (stack?.item === item ? stack.count : 0), 0)

const animalOf = (snapshot: Snapshot, id: string): Animal => sheepOf(snapshot).find((sheep) => sheep.id === id)!.animal

/** Starts a survival world on a flat floor, with two-block walls and open pits around the player. */
const startPen = async (page: Page, session: string, pits: ReadonlyArray<number>, items: ReadonlyArray<readonly [item: string, count: number]>) => {
  await startGameSession(page, session, 'peaceful')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  for (let x = 6; x <= 10; x += 1) {
    for (let z = 7; z <= 9; z += 1) {
      const pit = z === CENTRE.z && pits.includes(x)
      for (const y of pit ? [] : [FLOOR, FLOOR + 1]) await setBlock(page, { block: 'stone', x, y, z })
    }
  }
  for (const [item, count] of items) await command(page, 'give', { item, count })
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#game-canvas') })
    document.dispatchEvent(new Event('pointerlockchange'))
  })

  const read = () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot')
  const now = async (): Promise<Snapshot> => (await read()).value
  const until = (description: string, reached: (snapshot: Snapshot) => boolean): Promise<Snapshot> =>
    waitForSimulationProgress(page, read, reached, { description })
  return {
    now,
    until,
    aSecondLater: async (): Promise<Snapshot> => {
      const start = (await now()).environmentalContact.simulationElapsedSecs
      return until('a second passes', ({ environmentalContact }) => environmentalContact.simulationElapsedSecs >= start + 1)
    },
    select: async (item: string): Promise<void> => {
      const slot = (await now()).inventory.slots.findIndex((stack) => stack?.item === item)
      expect(slot, `${item} is in the hotbar`).toBeGreaterThanOrEqual(0)
      expect(slot, `${item} is in the hotbar`).toBeLessThan(9)
      await page.keyboard.press(`Digit${String(slot + 1)}`)
    },
    use: async (): Promise<void> => {
      await page.mouse.down({ button: 'right' })
      await page.waitForTimeout(100)
      await page.mouse.up({ button: 'right' })
    },
  }
}

test('two fed sheep have a lamb, rest before they breed again, and the lamb grows up', { tag: '@ledger:worldgen/passive-animals' }, async ({ page }, testInfo) => {
  const { now, until, aSecondLater, select, use } = await startPen(page, 'animal-breeding', [LEFT.x, RIGHT.x], [['wheat', 10]])
  const lookInto = ({ yawRadians }: { readonly yawRadians: number }): Promise<void> =>
    travel(page, { ...CENTRE, pose: { y: FLOOR + 2, yawRadians, pitchRadians: LOOK_DOWN } })
  await lookInto(LEFT)
  for (const x of [-1, 1]) await command(page, 'spawn', { kind: 'sheep', x, y: -2, z: 0 })
  const flock = sheepOf(await now())
  expect(flock.map(({ x }) => Math.floor(x))).toEqual([LEFT.x, RIGHT.x])
  const parents = flock.map(({ id }) => id)
  await select('wheat')

  const lamb = await test.step('two fed sheep have a lamb', async () => {
    for (const [index, side] of [LEFT, RIGHT].entries()) {
      await lookInto(side)
      await use()
      await until('the sheep takes the wheat', (current) => animalOf(current, parents[index]!).loveTicks > 0)
    }
    expect(countOf(await now(), 'wheat')).toBe(8)
    const born = await until('a lamb is born', (current) => sheepOf(current).length === 3)
    const child = sheepOf(born).find(({ id }) => !parents.includes(id))!
    expect(child.animal.growthTicks).toBeGreaterThan(23_000)
    for (const id of parents) {
      expect(animalOf(born, id).loveTicks).toBe(0)
      expect(animalOf(born, id).breedingCooldownTicks).toBeGreaterThan(5_000)
    }
    await testInfo.attach('lamb', { body: await page.screenshot(), contentType: 'image/png' })
    return child
  })

  await test.step('a resting sheep refuses wheat until its cooldown runs out', async () => {
    // The lamb shares one parent's pit, so the other parent is the one alone under the crosshair.
    const alone = Math.floor(lamb.x) === LEFT.x ? 1 : 0
    const resting = parents[alone]!
    await lookInto([LEFT, RIGHT][alone]!)
    await use()
    const refused = await aSecondLater()
    expect(countOf(refused, 'wheat')).toBe(8)
    expect(animalOf(refused, resting).loveTicks).toBe(0)

    await command(page, 'ageAnimals', { ticks: animalOf(refused, resting).breedingCooldownTicks - 60 })
    expect(animalOf(await now(), resting).breedingCooldownTicks).toBeGreaterThan(0)
    await until('the cooldown runs out', (current) => animalOf(current, resting).breedingCooldownTicks === 0)
    await use()
    const fed = await until('the rested sheep takes the wheat', (current) => animalOf(current, resting).loveTicks > 0)
    expect(countOf(fed, 'wheat')).toBe(7)
  })

  await test.step('the lamb grows up', async () => {
    const { growthTicks } = animalOf(await now(), lamb.id)
    expect(growthTicks).toBeGreaterThan(60)
    await command(page, 'ageAnimals', { ticks: growthTicks - 60 })
    expect(animalOf(await now(), lamb.id).growthTicks).toBeGreaterThan(0)
    await until('the lamb is an adult', (current) => animalOf(current, lamb.id).growthTicks === 0)
  })
})

test('shears take the wool of a sheep once', { tag: '@ledger:worldgen/passive-animals' }, async ({ page }) => {
  const { now, until, aSecondLater, select, use } = await startPen(page, 'sheep-shearing', [CENTRE.x], [['shears', 1]])
  // The fixture looks straight down, so a sheep in the player's own cell is under the crosshair.
  await command(page, 'spawn', { kind: 'sheep', x: 0, y: 0, z: 0 })
  const [sheep] = sheepOf(await now())
  await select('shears')
  await use()
  const shorn = await until('the wool is picked up', (current) => countOf(current, 'wool') > 0)
  expect(animalOf(shorn, sheep!.id).sheared).toBe(true)
  const { inventory } = await aSecondLater()
  await use()
  const after = await aSecondLater()
  expect(after.inventory).toEqual(inventory)
})
