import type { Page } from '@playwright/test'

import { lockPointer, lookAt } from './input'
import { observe } from './observe'

/** Height of the camera above the feet position the QA snapshot reports. */
export const EYE_HEIGHT = 1.62

export type Point = Readonly<{ x: number; y: number; z: number }>

type PoseSnapshot = { pose: { feetPosition: Point; pitchRadians: number } }

export const feet = async (page: Page): Promise<Point> =>
  (await observe<PoseSnapshot>(page, 'gameplay.snapshot')).pose.feetPosition

export const horizontalDistance = (from: Point, to: Point): number => Math.hypot(to.x - from.x, to.z - from.z)

/** The host's forward axis at yaw 0 is -z, and a positive pitch looks up. */
export const anglesTo = (from: Point, target: Point): { yaw: number; pitch: number } => {
  const eyeY = from.y + EYE_HEIGHT
  return {
    yaw: Math.atan2(from.x - target.x, from.z - target.z),
    pitch: Math.atan2(target.y - eyeY, horizontalDistance(from, target)),
  }
}

export const ensurePointerLock = async (page: Page): Promise<void> => {
  const locked = await page.evaluate(() => document.pointerLockElement === document.querySelector('#game-canvas'))
  if (!locked) await lockPointer(page)
}

const AIM_ERROR_RADIANS = 0.05
const MAX_AIMS = 5

/**
 * Looks at `target` from where the player comes to rest. A walk or a jump carries on for some
 * frames after its key is up, so an aim taken from the first position read can miss the target.
 */
export const lookAtPoint = async (page: Page, target: Point): Promise<void> => {
  let aim = anglesTo(await feet(page), target)
  for (let taken = 1; taken <= MAX_AIMS; taken += 1) {
    await lookAt(page, aim.yaw, aim.pitch)
    const { yaw, pitch } = anglesTo(await feet(page), target)
    const turned = Math.atan2(Math.sin(yaw - aim.yaw), Math.cos(yaw - aim.yaw))
    if (Math.abs(turned) < AIM_ERROR_RADIANS && Math.abs(pitch - aim.pitch) < AIM_ERROR_RADIANS) return
    aim = { yaw, pitch }
  }
}

export type WalkOptions = Readonly<{
  /** Horizontal distance from the destination that counts as arrived. */
  within?: number
  timeoutMs?: number
  /** Ends the walk early, for example once a dropped item is in the inventory. */
  until?: () => Promise<boolean>
}>

const STRIDE_MS = 200
const WALK_METRES_PER_SECOND = 4.317
const STALLED_METRES = 0.05
const HOLD_KEY_BEYOND_METRES = 4
const JUMP_MS = 1_000

/** A jump clears a block only around its top, so both keys stay down until the step is taken or the jump is over. */
export const jumpForward = async (page: Page, from: Point, deadline: number): Promise<void> => {
  const landing = Math.min(Date.now() + JUMP_MS, deadline)
  await page.keyboard.down('Space')
  try {
    let moved = 0
    while (moved < STALLED_METRES && Date.now() < landing) moved = horizontalDistance(from, await feet(page))
  } finally {
    await page.keyboard.up('Space')
  }
}

/**
 * Walks in a straight line, turning before each stride and jumping when a stride
 * made no ground. It chooses no route: waypoints are the autopilot's decision.
 */
export const walkTo = async (page: Page, destination: Point, options: WalkOptions = {}): Promise<boolean> => {
  const within = options.within ?? 0.35
  const deadline = Date.now() + (options.timeoutMs ?? 15_000)
  let previous: Point | undefined
  try {
    while (Date.now() < deadline) {
      if (await options.until?.()) return true
      const here = await feet(page)
      const distance = horizontalDistance(here, destination)
      if (distance <= within) {
        await page.keyboard.up('KeyW')
        if (options.until === undefined) return true
        // Standing on the spot: the condition can still take some frames to hold.
        await page.waitForTimeout(STRIDE_MS)
        continue
      }
      const stalled = previous !== undefined && horizontalDistance(previous, here) < STALLED_METRES
      previous = here
      if (distance <= HOLD_KEY_BEYOND_METRES) await page.keyboard.up('KeyW')
      await lookAt(page, anglesTo(here, destination).yaw, 0)
      await page.keyboard.down('KeyW')
      if (stalled) {
        await jumpForward(page, here, deadline)
        continue
      }
      if (distance > HOLD_KEY_BEYOND_METRES) continue
      await page.waitForTimeout(Math.min(STRIDE_MS, (distance / WALK_METRES_PER_SECOND) * 1000))
      await page.keyboard.up('KeyW')
    }
    return false
  } finally {
    await page.keyboard.up('KeyW')
  }
}

const SNEAK_METRES_PER_SECOND = 1.295
export const SETTLED_METRES = 0.1
const SETTLE_STEPS = 10
const REST_MS = 100

/**
 * Sneaks the last part of a way back onto `spot`: `walkTo` stops up to 0.35 short, and a step at
 * walking speed is too long to correct that. Returns whether the player stands on it in the end.
 */
export const settleAt = async (page: Page, spot: Point): Promise<boolean> => {
  for (let step = 0; ; step += 1) {
    // The last stride carries on for some frames after its key is up.
    await page.waitForTimeout(REST_MS)
    const here = await feet(page)
    const distance = horizontalDistance(here, spot)
    if (distance <= SETTLED_METRES) return true
    if (step === SETTLE_STEPS) return false
    await lookAt(page, anglesTo(here, spot).yaw, 0)
    await page.keyboard.down('ShiftLeft')
    await page.keyboard.down('KeyW')
    try {
      await page.waitForTimeout(Math.min(STRIDE_MS, (distance / SNEAK_METRES_PER_SECOND) * 1000))
    } finally {
      await page.keyboard.up('KeyW')
      await page.keyboard.up('ShiftLeft')
    }
  }
}
