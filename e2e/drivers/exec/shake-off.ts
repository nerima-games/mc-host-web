import type { Page } from '@playwright/test'

import { lookAt } from '../input'
import { anglesTo, horizontalDistance, jumpForward, settleAt, walkTo, type Point } from '../navigate'
import { observe } from '../observe'

type Scene = Readonly<{
  pose: Readonly<{ feetPosition: Point }>
  entities: ReadonlyArray<Readonly<{ kind: string; feetPosition: Point }>>
}>

/** Where the mouse is across the page, and the way the player looks with it there. */
type Mouse = Readonly<{ x: number; yaw: number }>

/** A creeper follows a player from here, and lights its fuse at three blocks. */
const FOLLOWING = 16
/** One in a cave below cannot get here. */
const SAME_GROUND = 5
/** It walks at half the speed of the player, so it is led on at this distance. */
const LEAD = 10
/** Nearer than this, the player goes round it. */
const BERTH = 14
/** At this angle from straight away from it, a sprint still gains on it. */
const WIDEST = Math.PI / 3
/** Led this far from the workplace, it loses the player on the way back. */
const FAR = 42
/** Both from the workplace of J10: across the desert to the south, then east along it, south of a rock. The land straight east is sea, and there are pits to the south-west. */
const BY = { x: 2, z: 35.5 }
const LEAD_TO = { x: 29.5, z: 47.5 }
const PASSED = 3
/** Back this far west, the way north is over land, wherever along it the creeper stands. */
const CLEAR_OF_SEA = 7.5
const TURN = 0.1
const RADIANS_PER_PIXEL = 0.0022
const MOUSE_Y = 360
const STUCK_METRES = 0.05
const WAIT_MS = 100
/** One that stands this long has no way to where the player is, such as the edge of a block. */
const STANDS_MS = 1_000
const RUN_TIMEOUT_MS = 45_000
const ATTEMPTS = 2

const look = async (page: Page): Promise<{ here: Point; creeper: Point | undefined }> => {
  const { pose, entities } = await observe<Scene>(page, 'gameplay.snapshot')
  const here = pose.feetPosition
  const [creeper] = entities
    .filter(({ kind, feetPosition }) => kind === 'creeper' && Math.abs(feetPosition.y - here.y) <= SAME_GROUND)
    .map(({ feetPosition }) => feetPosition)
    .sort((a, b) => horizontalDistance(here, a) - horizontalDistance(here, b))
  return { here, creeper }
}

const within = (from: Point, creeper: Point | undefined, blocks: number): creeper is Point =>
  creeper !== undefined && horizontalDistance(from, creeper) <= blocks

const wrapped = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle))

/** Towards `goal`, but around a creeper on the way. */
const yawTowards = (here: Point, goal: Point, creeper: Point | undefined): number => {
  const { yaw } = anglesTo(here, goal)
  if (!within(here, creeper, BERTH)) return yaw
  const away = anglesTo(creeper, here).yaw
  const off = wrapped(yaw - away)
  return Math.abs(off) <= WIDEST ? yaw : away + Math.sign(off) * WIDEST
}

/**
 * Turns with one mouse move from a known direction. `lookAt` first takes the mouse back to the
 * middle, which turns a player who is running off the way, and then needs several more moves.
 */
const steering = (page: Page, mouse: Mouse): ((yaw: number) => Promise<void>) => {
  let { x, yaw: facing } = mouse
  return async (yaw) => {
    const turn = wrapped(yaw - facing)
    if (Math.abs(turn) <= TURN) return
    x -= turn / RADIANS_PER_PIXEL
    facing = yaw
    await page.mouse.move(x, MOUSE_Y, { steps: 5 })
  }
}

/** Sprints where `heading` says until `done`, standing still while `wait` holds. */
const run = async (
  page: Page,
  steer: (yaw: number) => Promise<void>,
  heading: (here: Point, creeper: Point | undefined) => number,
  done: (here: Point, creeper: Point | undefined) => boolean,
  wait: (here: Point, creeper: Point | undefined) => boolean = () => false,
): Promise<void> => {
  const deadline = Date.now() + RUN_TIMEOUT_MS
  let previous: Point | undefined
  try {
    while (Date.now() < deadline) {
      const { here, creeper } = await look(page)
      if (done(here, creeper)) return
      if (wait(here, creeper)) {
        await page.keyboard.up('KeyW')
        previous = undefined
        await page.waitForTimeout(WAIT_MS)
        continue
      }
      await steer(heading(here, creeper))
      await page.keyboard.down('ControlLeft')
      await page.keyboard.down('KeyW')
      if (previous !== undefined && horizontalDistance(previous, here) < STUCK_METRES) await jumpForward(page, here, deadline)
      previous = here
      await page.waitForTimeout(WAIT_MS)
    }
  } finally {
    await page.keyboard.up('KeyW')
    await page.keyboard.up('ControlLeft')
  }
}

const from = (workplace: Point, { x, z }: Readonly<{ x: number; z: number }>): Point =>
  ({ x: workplace.x + x, y: workplace.y, z: workplace.z + z })

/** Whether the creeper is still coming, asked at every look. */
const coming = (): ((creeper: Point) => boolean) => {
  let last: Readonly<{ at: Point; since: number }> | undefined
  return (creeper) => {
    if (last === undefined || horizontalDistance(last.at, creeper) >= STUCK_METRES) last = { at: creeper, since: Date.now() }
    return Date.now() - last.since < STANDS_MS
  }
}

/** Leads a creeper that is after the player away from `workplace`, and comes back without it. */
export const shakeOff = async (page: Page, workplace: Point, mouse: Mouse): Promise<void> => {
  let at = mouse
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const { here, creeper } = await look(page)
    if (!within(here, creeper, FOLLOWING)) return
    const steer = steering(page, at)
    const to = (goal: Point) => (feet: Point, seen: Point | undefined) => yawTowards(feet, goal, seen)
    const near = (goal: Point, blocks: number) => (feet: Point) => horizontalDistance(feet, goal) <= blocks
    const led = (feet: Point, seen: Point | undefined) =>
      !within(feet, seen, FOLLOWING) || horizontalDistance(workplace, seen) >= FAR
    const follows = coming()
    const wait = (feet: Point, seen: Point | undefined) => seen !== undefined && follows(seen) && !within(feet, seen, LEAD)
    const by = from(workplace, BY)
    await run(page, steer, to(by), (feet, seen) => near(by, PASSED)(feet) || led(feet, seen), wait)
    await run(page, steer, to(from(workplace, LEAD_TO)), led, wait)
    await run(page, steer, to(by), (feet) => feet.x <= workplace.x + CLEAR_OF_SEA)
    await run(page, steer, to(workplace), near(workplace, 1))
    if (!(await walkTo(page, workplace))) throw new Error('the way back to the workplace is blocked')
    await settleAt(page, workplace)
    at = { x: await lookAt(page, 0, 0), yaw: 0 }
  }
}
