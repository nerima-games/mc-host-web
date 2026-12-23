import type { Page } from '@playwright/test'
import type { AutopilotIntent, AutopilotOutcome } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, feet, horizontalDistance, lookAtPoint, walkTo, type Point } from '../navigate'
import { autopilotObservation, totalItems } from './observation'
import { centreOf } from './screen'

type Intent<Tag extends AutopilotIntent['_tag']> = Extract<AutopilotIntent, { _tag: Tag }>

const BLOCK_REACH = 3.5
const MELEE_REACH = 2.5
const BREAK_TIMEOUT_MS = 30_000
const EFFECT_TIMEOUT_MS = 10_000
const PICKUP_TIMEOUT_MS = 5_000

const blockAt = async (page: Page, position: Point): Promise<boolean> =>
  (await autopilotObservation(page)).blocks.some(({ position: seen }) =>
    seen.x === position.x && seen.y === position.y && seen.z === position.z)

const approach = async (page: Page, target: Point, reach: number): Promise<boolean> =>
  horizontalDistance(await feet(page), target) <= reach || walkTo(page, target, { within: reach - 0.5 })

/** Dropped items are picked up by standing near them, so walk to where they appeared. */
const collect = async (page: Page, at: Point, held: number): Promise<void> => {
  await walkTo(page, at, {
    within: 0.2,
    timeoutMs: PICKUP_TIMEOUT_MS,
    until: async () => totalItems(await autopilotObservation(page)) > held,
  })
}

const eventually = async (page: Page, done: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await done()) return true
    await page.waitForTimeout(100)
  }
  return done()
}

const rightClick = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
}

export const walk = async (page: Page, intent: Intent<'Walk'>): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  return await walkTo(page, intent.destination) ? { _tag: 'Completed' } : { _tag: 'Failed', reason: 'Blocked' }
}

export const look = async (page: Page, intent: Intent<'Look'>): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, intent.target)
  return { _tag: 'Completed' }
}

export const breakBlock = async (page: Page, intent: Intent<'Break'>): Promise<AutopilotOutcome> => {
  const centre = centreOf(intent.target)
  await ensurePointerLock(page)
  if (!(await approach(page, centre, BLOCK_REACH))) return { _tag: 'Failed', reason: 'OutOfReach' }
  await lookAtPoint(page, centre)
  // "Gone" is judged by sight, so the block has to be in sight before the button goes down.
  if (!(await eventually(page, () => blockAt(page, intent.target), EFFECT_TIMEOUT_MS))) {
    return { _tag: 'Failed', reason: 'Blocked' }
  }
  const held = totalItems(await autopilotObservation(page))
  await page.mouse.down()
  const broken = await eventually(page, async () => !(await blockAt(page, intent.target)), BREAK_TIMEOUT_MS)
  await page.mouse.up()
  if (!broken) return { _tag: 'TimedOut' }
  await collect(page, centre, held)
  return { _tag: 'Completed' }
}

export const place = async (page: Page, intent: Intent<'Place'>): Promise<AutopilotOutcome> => {
  const { x, y, z } = intent.target
  await ensurePointerLock(page)
  // The top face of the block below the target cell.
  await lookAtPoint(page, { x: x + 0.5, y: y - 0.01, z: z + 0.5 })
  await rightClick(page)
  return await eventually(page, () => blockAt(page, intent.target), EFFECT_TIMEOUT_MS)
    ? { _tag: 'Completed' }
    : { _tag: 'Failed', reason: 'Blocked' }
}

export const useBlock = async (page: Page, intent: Intent<'UseBlock'>): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, centreOf(intent.target))
  await rightClick(page)
  return { _tag: 'Completed' }
}

export const useItem = async (page: Page): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  const here = await feet(page)
  // Aim above the horizon so the click uses the item and not a block behind it.
  await lookAtPoint(page, { x: here.x, y: here.y + 10, z: here.z - 3 })
  const held = totalItems(await autopilotObservation(page))
  // Food is consumed only while the button stays down.
  await page.mouse.down({ button: 'right' })
  const used = await eventually(page, async () => totalItems(await autopilotObservation(page)) < held, EFFECT_TIMEOUT_MS)
  await page.mouse.up({ button: 'right' })
  return used ? { _tag: 'Completed' } : { _tag: 'Failed', reason: 'Unavailable' }
}

/** `Completed` means one swing was made; the autopilot observes again to see what it hit. */
export const attack = async (page: Page, intent: Intent<'Attack'>): Promise<AutopilotOutcome> => {
  const find = async () => (await autopilotObservation(page)).entities.find(({ id }) => id === intent.target)
  await ensurePointerLock(page)
  const seen = await find()
  if (seen === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
  if (!(await approach(page, seen.position, MELEE_REACH))) return { _tag: 'Failed', reason: 'OutOfReach' }
  const target = await find() ?? seen
  await lookAtPoint(page, { ...target.position, y: target.position.y + 0.7 })
  const held = totalItems(await autopilotObservation(page))
  await page.mouse.down()
  await page.mouse.up()
  await page.waitForTimeout(600)
  if (await find() === undefined) await collect(page, target.position, held)
  return { _tag: 'Completed' }
}

export const wait = async (page: Page, intent: Intent<'Wait'>): Promise<AutopilotOutcome> => {
  const until = (await autopilotObservation(page)).tick + intent.ticks
  // Simulation ticks fall behind wall time on a slow renderer, so the bound is generous.
  const elapsed = await eventually(page, async () => (await autopilotObservation(page)).tick >= until, intent.ticks * 500)
  return elapsed ? { _tag: 'Completed' } : { _tag: 'TimedOut' }
}
