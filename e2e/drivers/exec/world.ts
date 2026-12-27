import type { Page } from '@playwright/test'
import { blockTypeOfId, position, PositionAxis, type Position } from '@nerima-games/mc-kernel'
import { BlockLength, voxelRaycast, type VoxelHit } from '@nerima-games/mc-physics'
import type { AutopilotIntent, AutopilotObservation, AutopilotOutcome } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'

import { EYE_HEIGHT, SETTLED_METRES, ensurePointerLock, feet, horizontalDistance, lookAtPoint, settleAt, walkTo, type Point } from '../navigate'
import { autopilotObservation, totalItems } from './observation'
import { centreOf } from './screen'

type Intent<Tag extends AutopilotIntent['_tag']> = Extract<AutopilotIntent, { _tag: Tag }>

const BLOCK_REACH = 3.5
const MELEE_REACH = 2.5
const BREAK_TIMEOUT_MS = 30_000
const EFFECT_TIMEOUT_MS = 10_000
const PICKUP_TIMEOUT_MS = 5_000

export const shows = ({ blocks }: AutopilotObservation, position: Point): boolean =>
  blocks.some(({ position: seen }) => seen.x === position.x && seen.y === position.y && seen.z === position.z)

const blockAt = async (page: Page, position: Point): Promise<boolean> => shows(await autopilotObservation(page), position)

const SIGHT = 6

const cellKey = ({ x, y, z }: Point): string =>
  `${String(Math.floor(x))},${String(Math.floor(y))},${String(Math.floor(z))}`

/** The first of `cells` on the line from `eye`, found as the game finds its target: cell by cell, however short the way through each is. */
const firstOnLine = (eye: Position, direction: Position, length: number, cells: ReadonlySet<string>): Option.Option<VoxelHit> =>
  Result.getOrThrow(voxelRaycast(eye, direction, BlockLength(length), (x, y, z) => cells.has(cellKey({ x, y, z }))))

const isFluid = ({ block }: AutopilotObservation['blocks'][number]): boolean => {
  const type = Result.getOrThrow(blockTypeOfId(block))
  return type === 'water' || type === 'lava'
}

/** The block under the crosshair, which is the one a held button digs. */
export const targeted = (
  { blocks, pose: { feetPosition: from, yawRadians, pitchRadians } }: Pick<AutopilotObservation, 'blocks' | 'pose'>,
): string | undefined => {
  const solid = new Set(blocks.filter((block) => !isFluid(block)).map(({ position }) => cellKey(position)))
  const level = Math.cos(pitchRadians)
  const hit = firstOnLine(
    position(from.x, PositionAxis(from.y + EYE_HEIGHT), from.z),
    position(PositionAxis(-Math.sin(yawRadians) * level), PositionAxis(Math.sin(pitchRadians)), PositionAxis(-Math.cos(yawRadians) * level)),
    SIGHT,
    solid,
  )
  return Option.getOrUndefined(Option.map(hit, ({ bx, by, bz }) => cellKey({ x: bx, y: by, z: bz })))
}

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

/** Digs whatever is under the crosshair until `done`. One press breaks one block, so each block takes a press of its own. */
export const dig = async (page: Page, done: (seen: AutopilotObservation) => boolean): Promise<boolean> => {
  let digging = targeted(await autopilotObservation(page))
  await page.mouse.down()
  const finished = await eventually(page, async () => {
    const seen = await autopilotObservation(page)
    if (done(seen)) return true
    const next = targeted(seen)
    if (next !== digging) {
      await page.mouse.up()
      await page.mouse.down()
      digging = next
    }
    return false
  }, BREAK_TIMEOUT_MS)
  await page.mouse.up()
  return finished
}

const stances = new WeakMap<Page, Point>()

/** Where the player digs from. The spot of the last dig counts while the player is back on it, so that small errors do not add up. */
const stanceOf = async (page: Page): Promise<Point> => {
  const here = await feet(page)
  const last = stances.get(page)
  if (last !== undefined && horizontalDistance(here, last) <= 2 * SETTLED_METRES) return last
  stances.set(page, here)
  return here
}

export const breakBlock = async (page: Page, intent: Intent<'Break'>): Promise<Acted> => {
  const centre = centreOf(intent.target)
  await ensurePointerLock(page)
  if (!(await approach(page, centre, BLOCK_REACH))) return { outcome: { _tag: 'Failed', reason: 'OutOfReach' } }
  await lookAtPoint(page, centre)
  // Turning towards the target can put a nearer block in front of it that was out of view before.
  const facing = await autopilotObservation(page)
  const inFront = shows(facing, intent.target) ? undefined : targeted(facing)
  if (inFront !== undefined) await dig(page, (seen) => shows(seen, intent.target) || targeted(seen) !== inFront)
  // "Gone" is judged by sight, so the block has to be in sight before the button goes down.
  if (!(await eventually(page, () => blockAt(page, intent.target), EFFECT_TIMEOUT_MS))) {
    return { outcome: { _tag: 'Failed', reason: 'Blocked' } }
  }
  const held = totalItems(await autopilotObservation(page))
  const stance = await stanceOf(page)
  if (!(await dig(page, (seen) => !shows(seen, intent.target)))) return { outcome: { _tag: 'TimedOut' } }
  await collect(page, centre, held)
  // What the autopilot uses next can be out of its sight from where the drop lay, or even 0.2 blocks off its stance.
  if (await walkTo(page, stance) && await settleAt(page, stance)) return { outcome: { _tag: 'Completed' } }
  // The block is gone all the same, so the autopilot goes on and the run's record says where from.
  const off = horizontalDistance(await feet(page), stance)
  return { outcome: { _tag: 'Completed' }, note: `ended ${off.toFixed(2)} from its stance` }
}

/** The six neighbours a block can be placed against, the one below first. */
const NEIGHBOURS = [[0, -1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0], [0, 1, 0]] as const

/**
 * A point to right click so that the block lands in `target`: just inside a neighbour whose face
 * the eye reaches through `target`. The top face of the block below when no face qualifies.
 */
export const placementAim = (
  { blocks, pose: { feetPosition: from } }: Pick<AutopilotObservation, 'blocks' | 'pose'>,
  target: Point,
): Point => {
  const solid = new Set(blocks.map(({ position }) => cellKey(position)))
  const aimAt = ([dx, dy, dz]: (typeof NEIGHBOURS)[number]): Point =>
    ({ x: target.x + 0.5 + dx * 0.51, y: target.y + 0.5 + dy * 0.51, z: target.z + 0.5 + dz * 0.51 })
  const face = NEIGHBOURS.find((offset) => {
    const [dx, dy, dz] = offset
    const neighbour = cellKey({ x: target.x + dx, y: target.y + dy, z: target.z + dz })
    const eye = position(from.x, PositionAxis(from.y + EYE_HEIGHT), from.z)
    const aim = aimAt(offset)
    const line = position(PositionAxis(aim.x - eye.x), PositionAxis(aim.y - eye.y), PositionAxis(aim.z - eye.z))
    const hit = firstOnLine(eye, line, Math.hypot(line.x, line.y, line.z), solid)
    return Option.exists(hit, ({ bx, by, bz, normal }) =>
      cellKey({ x: bx, y: by, z: bz }) === neighbour
        && cellKey({ x: bx + normal.x, y: by + normal.y, z: bz + normal.z }) === cellKey(target))
  })
  return aimAt(face ?? NEIGHBOURS[0])
}

export const place = async (page: Page, intent: Intent<'Place'>): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, placementAim(await autopilotObservation(page), intent.target))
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

/** `note` goes into the list of intents that a failed run shows. */
export type Acted = Readonly<{ outcome: AutopilotOutcome; seen?: AutopilotObservation; note?: string }>

/** The autopilot takes a thrown eye's bearing from a position it has left the thrower by. */
const showsThrownEye = ({ entities, pose }: AutopilotObservation): boolean =>
  entities.some(({ kind, position }) => kind === 'eye_of_ender' && horizontalDistance(pose.feetPosition, position) > 0)

/**
 * A thrown eye leaves sight within a second, so the observation that shows it is
 * returned for the next decision instead of being taken again after the click.
 */
export const useItem = async (page: Page): Promise<Acted> => {
  await ensurePointerLock(page)
  const here = await feet(page)
  // Aim above the horizon so the click uses the item and not a block behind it.
  await lookAtPoint(page, { x: here.x, y: here.y + 10, z: here.z - 3 })
  const held = totalItems(await autopilotObservation(page))
  // Food is consumed only while the button stays down.
  await page.mouse.down({ button: 'right' })
  let seen: AutopilotObservation | undefined
  const used = await eventually(page, async () => {
    const now = await autopilotObservation(page)
    if (showsThrownEye(now)) seen = now
    return totalItems(now) < held
  }, EFFECT_TIMEOUT_MS)
  await page.mouse.up({ button: 'right' })
  const outcome: AutopilotOutcome = used ? { _tag: 'Completed' } : { _tag: 'Failed', reason: 'Unavailable' }
  return seen === undefined ? { outcome } : { outcome, seen }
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
