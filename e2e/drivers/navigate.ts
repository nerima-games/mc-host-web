import type { Page } from '@playwright/test'

import { lockPointer, lookAt } from './input'
import { observe } from './observe'
import { autopilotObservation } from './exec/observation'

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

export const lookAtPoint = async (page: Page, target: Point): Promise<void> => {
  const { yaw, pitch } = anglesTo(await feet(page), target)
  await lookAt(page, yaw, pitch)
}

export type WalkOptions = Readonly<{
  /** Horizontal distance from the destination that counts as arrived. */
  within?: number
  timeoutMs?: number
  /** Ends the walk early, for example once a dropped item is in the inventory. */
  until?: () => Promise<boolean>
}>

const STRIDE_MS = 200
const WALK_METRES_PER_SECOND = 4.3
const STALLED_METRES = 0.05

/**
 * Walks in a straight line, turning before each stride and jumping when a stride
 * made no ground. It chooses no route: waypoints are the autopilot's decision.
 */
export const walkTo = async (page: Page, destination: Point, options: WalkOptions = {}): Promise<boolean> => {
  const within = options.within ?? 0.35
  const deadline = Date.now() + (options.timeoutMs ?? 15_000)
  let previous: Point | undefined
  const started = Date.now()
  let strides = 0
  let stalls = 0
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
    strides += 1
    if (stalled) stalls += 1
    await lookAt(page, anglesTo(here, destination).yaw, 0)
    await page.keyboard.down('KeyW')
    if (stalled) await page.keyboard.press('Space', { delay: 100 })
    // Far from the destination the key stays down while the next position is read.
    if (distance > 4) continue
    await page.waitForTimeout(Math.min(STRIDE_MS, (distance / WALK_METRES_PER_SECOND) * 1000))
    await page.keyboard.up('KeyW')
  }
  await page.keyboard.up('KeyW')
  if (options.until === undefined && horizontalDistance(await feet(page), destination) <= within) return true
  const last = await feet(page)
  const seen = await autopilotObservation(page)
  const near = seen.blocks.filter(({ position }) => Math.abs(position.x + 0.5 - last.x) <= 2 && Math.abs(position.z + 0.5 - last.z) <= 2
    && position.y >= Math.floor(last.y) - 1 && position.y <= Math.floor(last.y) + 1)
  console.log('PROBE', JSON.stringify({ destination, last, ms: Date.now() - started, strides, stalls, near }))
  return false
}
