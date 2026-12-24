import { expect, type Page } from '@playwright/test'
import { test } from './catalog/cases/measured'

import type { RedstoneRowSnapshot } from '../apps/web/qa-redstone-rows'
import { REDSTONE_ROW_STAGE_NAMES, type RedstoneRowStageName } from '../apps/web/qa-redstone-row-stages'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const REDSTONE_TICK_SECS = 0.1
const HOPPER_CYCLE_SECS = 0.4
const FACINGS = ['north', 'south', 'west', 'east'] as const

const startRunningGame = async (page: Page, sessionId: string): Promise<void> => {
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
}

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const useTargetedBlock = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(50)
  await page.mouse.up({ button: 'right' })
}

const seed = (page: Page, stage: RedstoneRowStageName): Promise<RedstoneRowSnapshot> =>
  callQa(page, 'gameplay.seedRedstoneRow', REDSTONE_ROW_STAGE_NAMES.indexOf(stage))

const setLever = (page: Page, lever: 0 | 1, on: boolean): Promise<RedstoneRowSnapshot> =>
  callQa(page, 'gameplay.setRedstoneRowLever', 2 * lever + (on ? 1 : 0))

const setChestItems = (page: Page, count: number): Promise<RedstoneRowSnapshot> =>
  callQa(page, 'gameplay.setRedstoneRowChestItems', count)

const until = (page: Page, description: string, done: (current: RedstoneRowSnapshot) => boolean) =>
  waitForSimulationProgress(
    page,
    () => callQaWithFrames<RedstoneRowSnapshot>(page, 'gameplay.redstoneRowSnapshot'),
    done,
    { description },
  )

/** Reads the stage after the simulation has run this long, so "nothing happened" is a claim about simulated time. */
const after = async (page: Page, secs: number): Promise<RedstoneRowSnapshot> => {
  const { simulationElapsedSecs: from } = await callQa<RedstoneRowSnapshot>(page, 'gameplay.redstoneRowSnapshot')
  return until(page, `${String(secs)}s of simulation`, (current) => current.simulationElapsedSecs >= from + secs)
}

const isLit = (current: RedstoneRowSnapshot, lamp: string): boolean => current.cells[lamp]?.block === 'redstone_lamp_lit'
const untilLamp = (page: Page, lamp: string, lit: boolean) =>
  until(page, `${lamp} lamp is ${lit ? 'lit' : 'dark'}`, (current) => isLit(current, lamp) === lit)

/** The circuit remembers a lit lamp by its cell, so a stage goes dark before the next one reuses its cells. */
const switchOff = async (page: Page, lamp: string): Promise<void> => {
  await setLever(page, 0, false)
  await untilLamp(page, lamp, false)
}

const lastOnAt = (current: RedstoneRowSnapshot, cell: string): number =>
  current.transitions[cell]?.findLast(({ on }) => on)?.atSecs ?? Number.NaN

const countIn = (current: RedstoneRowSnapshot, container: string): number =>
  (current.containers[container] ?? []).reduce((total, { count }) => total + count, 0)

test('a repeater delays by its setting and holds its output while locked', { tag: ['@ledger:redstone/repeater'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-repeater-e2e')
  await seed(page, 'repeater')
  await grantPointerLock(page)

  const delays: Array<number> = []
  for (const setting of [1, 2, 3, 4]) {
    await until(page, `repeater is set to ${String(setting)}`, (current) => current.cells['part']?.state['delay'] === setting)
    await setLever(page, 0, true)
    const lit = await untilLamp(page, 'output', true)
    delays.push(lastOnAt(lit, 'output') - lastOnAt(lit, 'input'))
    await setLever(page, 0, false)
    await until(page, 'both lamps are dark', (current) => !isLit(current, 'input') && !isLit(current, 'output'))
    await useTargetedBlock(page)
  }
  const [shortest = Number.NaN] = delays
  expect(shortest).toBeGreaterThanOrEqual(REDSTONE_TICK_SECS / 2)
  delays.forEach((delay, index) => {
    expect(delay - shortest, `setting ${String(index + 1)}`).toBeCloseTo(index * REDSTONE_TICK_SECS, 3)
  })

  await until(page, 'the fifth click returns to 1', (current) => current.cells['part']?.state['delay'] === 1)
  await setLever(page, 1, true)
  await after(page, 1)
  await setLever(page, 0, true)
  await untilLamp(page, 'input', true)
  expect(isLit(await after(page, 1), 'output'), 'a locked repeater keeps its dark output').toBe(false)
  await setLever(page, 1, false)
  await untilLamp(page, 'output', true)
})

test('a comparator compares, subtracts, and measures a chest', { tag: ['@ledger:redstone/comparator'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-comparator-e2e')
  await seed(page, 'comparatorEqual')
  await grantPointerLock(page)
  await setLever(page, 0, true)
  await untilLamp(page, 'output', true)
  await setLever(page, 1, true)
  expect(isLit(await after(page, 1), 'output'), 'comparing passes a rear signal equal to the side').toBe(true)

  await useTargetedBlock(page)
  const subtracting = await untilLamp(page, 'output', false)
  expect(subtracting.cells['part']?.state['mode']).toBe('subtract')
  await setLever(page, 1, false)
  await untilLamp(page, 'output', true)
  await switchOff(page, 'output')

  await seed(page, 'comparatorWeakRear')
  await setLever(page, 0, true)
  await untilLamp(page, 'output', true)
  await setLever(page, 1, true)
  await untilLamp(page, 'output', false)

  await seed(page, 'comparatorContainer')
  expect(isLit(await after(page, 1), 'near'), 'an empty chest gives no signal').toBe(false)
  await setChestItems(page, 1)
  expect(isLit(await untilLamp(page, 'near', true), 'far')).toBe(false)
  // 1 + floor(14 * fill) first reaches 8, the length of the wire, when 864 of the 1728 places are taken.
  await setChestItems(page, 863)
  expect(isLit(await after(page, 1), 'far'), 'a signal of 7 stops one wire short').toBe(false)
  await setChestItems(page, 864)
  await untilLamp(page, 'far', true)
})

test('a piston pushes twelve blocks but not thirteen, and only a sticky one pulls', { tag: ['@ledger:redstone/piston'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-piston-e2e')
  await seed(page, 'pistonTwelve')
  await setLever(page, 0, true)
  const pushed = await until(page, 'twelve blocks move', (current) => current.cells['beyond']?.block === 'stone')
  expect(pushed.cells['head']?.block).toBe('piston_head')
  await setLever(page, 0, false)
  await until(page, 'the piston retracts', (current) => current.cells['head']?.block === 'air')
  const released = await after(page, 1)
  expect([released.cells['head']?.block, released.cells['first']?.block]).toEqual(['air', 'stone'])

  await seed(page, 'pistonThirteen')
  await setLever(page, 0, true)
  await untilLamp(page, 'lamp', true)
  const blocked = await after(page, 1)
  expect([blocked.cells['head']?.block, blocked.cells['last']?.block, blocked.cells['beyond']?.block]).toEqual(['stone', 'stone', 'air'])
  await switchOff(page, 'lamp')

  await seed(page, 'stickyPiston')
  await setLever(page, 0, true)
  await until(page, 'the block moves', (current) => current.cells['head']?.block === 'piston_head' && current.cells['first']?.block === 'stone')
  await setLever(page, 0, false)
  await until(page, 'the block comes back', (current) => current.cells['head']?.block === 'stone' && current.cells['first']?.block === 'air')
})

test('an observer facing any way answers a change with one two-tick pulse', { tag: ['@ledger:redstone/observer'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-observer-e2e')
  await seed(page, 'observer')
  const quiet = await after(page, 1)
  for (const facing of FACINGS) expect(quiet.transitions[`${facing}Output`], `${facing} before the change`).toEqual([])

  await callQa(page, 'gameplay.changeRedstoneRowWatchedBlocks')
  await until(page, 'every observer has pulsed', (current) =>
    FACINGS.every((facing) => (current.transitions[`${facing}Output`]?.length ?? 0) >= 2))
  const pulsed = await after(page, 1)
  for (const facing of FACINGS) {
    const pulse = pulsed.transitions[`${facing}Output`] ?? []
    expect(pulse.map(({ on }) => on), facing).toEqual([true, false])
    // Two game ticks are one redstone tick.
    expect((pulse[1]?.atSecs ?? Number.NaN) - (pulse[0]?.atSecs ?? Number.NaN), facing).toBeCloseTo(REDSTONE_TICK_SECS, 3)
  }
})

test('a hopper moves one item every eight ticks to its side and stops while powered', { tag: ['@ledger:redstone/hopper'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-hopper-e2e')
  const start = await seed(page, 'hopper')
  const total = countIn(start, 'source')
  const first = await until(page, 'the first item arrives', (current) => countIn(current, 'side') >= 1)
  const later = await after(page, 4)
  const elapsed = later.simulationElapsedSecs - first.simulationElapsedSecs
  const moved = countIn(later, 'side') - countIn(first, 'side')
  expect(Math.abs(moved - elapsed / HOPPER_CYCLE_SECS), `${String(moved)} items in ${String(elapsed)}s`).toBeLessThanOrEqual(1)
  expect(countIn(later, 'source') + countIn(later, 'hopper') + countIn(later, 'side')).toBe(total)
  expect(later.containers['side'], 'items stack instead of taking a slot each').toHaveLength(1)

  await setLever(page, 0, true)
  const stopped = await after(page, 0.5)
  const held = await after(page, 2)
  expect(held.containers).toEqual(stopped.containers)
  await setLever(page, 0, false)
  await until(page, 'the hopper moves again', (current) => countIn(current, 'side') > countIn(held, 'side'))
})

test('a dispenser acts once per rising edge: an arrow, an item, then lit TNT', { tag: ['@ledger:redstone/dispenser'] }, async ({ page }) => {
  await startRunningGame(page, 'redstone-dispenser-e2e')
  const start = await seed(page, 'dispenser')
  const contents = (current: RedstoneRowSnapshot) => (current.containers['dispenser'] ?? []).map(({ item }) => item)
  expect(contents(start)).toEqual(['arrow', 'dirt', 'tnt'])

  await setLever(page, 0, true)
  const shot = await until(page, 'the arrow leaves', (current) => current.arrowsLaunched > start.arrowsLaunched)
  expect(shot.arrowsLaunched).toBe(start.arrowsLaunched + 1)
  expect(contents(await after(page, 1)), 'a held signal does not fire again').toEqual(['dirt', 'tnt'])

  await setLever(page, 0, false)
  await after(page, 0.5)
  await setLever(page, 0, true)
  const ejected = await until(page, 'the item drops', (current) => contents(current).length === 1)
  expect(ejected.droppedItems).toContain('dirt')
  expect(ejected.litTnt).toEqual([])

  await setLever(page, 0, false)
  await after(page, 0.5)
  await setLever(page, 0, true)
  const lit = await until(page, 'the TNT is lit', (current) => current.litTnt.length > 0)
  expect(lit.litTnt).toEqual([{ x: 8.5, y: 122.5, z: 5.5 }])
  expect(contents(lit)).toEqual([])
  expect(lit.arrowsLaunched).toBe(start.arrowsLaunched + 1)
})
