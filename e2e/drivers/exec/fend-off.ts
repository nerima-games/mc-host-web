import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { Result } from 'effect'

import { anglesTo, ensurePointerLock, feet, horizontalDistance, settleAt, type Point } from '../navigate'
import { observe } from '../observe'
import { autopilotObservation } from './observation'
import { select } from './screen'

type Mob = Readonly<{ kind: string; feetPosition: Point }>
type Scene = Readonly<{
  pose: Readonly<{ feetPosition: Point; yawRadians: number; pitchRadians: number }>
  entities: ReadonlyArray<Mob>
}>

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray'])
const ARCHERS: ReadonlySet<string> = new Set(['skeleton', 'stray'])

const NEAR = 5
/** An attack reaches 3 blocks from the eyes, which are higher than the point aimed at. */
const SWING_REACH = 2.9
/**
 * A zombie hurts from 1.5 blocks and walks 2.5 blocks a second, the player 4.3. Backing out of its
 * reach while the weapon recovers keeps most of its blows from landing, however many follow.
 */
const STEP_BACK_WITHIN = 3.4
/** Farther off, the way back leads sideways, so that the player circles the place instead of leaving it. */
const CIRCLE_BEYOND = 5
/** A diamond pickaxe swings 1.2 times a second; an earlier blow does less damage. */
const RECOVERY_MS = 850
const FIGHT_TIMEOUT_MS = 60_000
/** From here `settleAt` sneaks the rest: one stride is longer than what is left. */
const RETURNED = 1
const STALLED = 0.02
const RADIANS_PER_PIXEL = 0.0022
/** Half the width of a zombie, seen from the end of the reach. */
const ON_TARGET_RADIANS = 0.1
/** Backwards is away from the mob only once the view is roughly on it. */
const FACING_RADIANS = 0.5

const sceneOf = (page: Page): Promise<Scene> => observe<Scene>(page, 'gameplay.snapshot')

const nearestAttacker = ({ entities, pose }: Scene): { readonly mob: Mob; readonly distance: number } | undefined =>
  entities
    .filter(({ kind }) => ATTACKERS.has(kind))
    .map((mob) => ({ mob, distance: horizontalDistance(pose.feetPosition, mob.feetPosition) }))
    .filter(({ mob, distance }) => distance <= NEAR && Math.abs(mob.feetPosition.y - pose.feetPosition.y) <= NEAR)
    .sort((a, b) => a.distance - b.distance)[0]

/** Once the portal is lit, going through it is the way out. */
const seesPortal = async (page: Page): Promise<boolean> =>
  (await autopilotObservation(page)).blocks.some(({ block }) => Result.getOrThrow(blockTypeOfId(block)) === 'nether_portal')

/** The keys that lead away from what the player faces, towards `stance` once that is far. */
const retreat = (here: Point, yaw: number, stance: Point): ReadonlyArray<string> => {
  if (horizontalDistance(here, stance) <= CIRCLE_BEYOND) return ['KeyS']
  // The player's right at this yaw is (cos, -sin).
  const right = (stance.x - here.x) * Math.cos(yaw) - (stance.z - here.z) * Math.sin(yaw)
  return ['KeyS', right > 0 ? 'KeyD' : 'KeyA']
}

/**
 * Fights the mobs nearby with the pickaxe and goes back to where the player stood, turning round
 * for a mob that comes near on the way. The autopilot builds without watching for mobs, and a
 * night brings them while it does.
 * Returns whether there was a fight, after which the item in hand is another one.
 */
export const fendOff = async (page: Page): Promise<boolean> => {
  if (nearestAttacker(await sceneOf(page)) === undefined || await seesPortal(page)) return false
  const stance = await feet(page)
  const slotIndex = (await autopilotObservation(page)).storage.inventory.slots.findIndex((stack) => stack?.item === 'diamond_pickaxe')
  if (slotIndex !== -1) await select(page, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } })
  await ensurePointerLock(page)
  // `lookAt` first brings the pointer back to the middle, which turns the view away and takes as
  // long as the weapon needs to recover. Here the pointer keeps following the mob instead.
  let pointer = { x: 640, y: 360 }
  await page.mouse.move(pointer.x, pointer.y)
  await sceneOf(page)
  let held: ReadonlyArray<string> = []
  const hold = async (keys: ReadonlyArray<string>): Promise<void> => {
    for (const key of held) if (!keys.includes(key)) await page.keyboard.up(key)
    for (const key of keys) if (!held.includes(key)) await page.keyboard.down(key)
    held = keys
  }
  const deadline = Date.now() + FIGHT_TIMEOUT_MS
  let readyAt = 0
  let previous = stance
  try {
    while (Date.now() < deadline) {
      const scene = await sceneOf(page)
      const { feetPosition: here, yawRadians, pitchRadians } = scene.pose
      const nearest = nearestAttacker(scene)
      if (nearest === undefined && horizontalDistance(here, stance) <= RETURNED) break
      const aim = nearest === undefined
        ? { yaw: anglesTo(here, stance).yaw, pitch: 0 }
        : anglesTo(here, { ...nearest.mob.feetPosition, y: nearest.mob.feetPosition.y + 0.7 })
      const yawOff = Math.atan2(Math.sin(aim.yaw - yawRadians), Math.cos(aim.yaw - yawRadians))
      const pitchOff = aim.pitch - pitchRadians
      const stalled = held.length > 0 && horizontalDistance(previous, here) < STALLED
      previous = here
      const recovering = Date.now() < readyAt
      const keys = Math.abs(yawOff) > FACING_RADIANS ? []
        : nearest === undefined ? ['KeyW']
          : recovering && nearest.distance < STEP_BACK_WITHIN ? retreat(here, yawRadians, stance)
            // The others walk up by themselves, and the first blow is free when they do.
            : ARCHERS.has(nearest.mob.kind) && nearest.distance > SWING_REACH ? ['KeyW'] : []
      await hold(stalled && keys.length > 0 ? [...keys, 'Space'] : keys)
      if (nearest !== undefined && !recovering && nearest.distance <= SWING_REACH
        && Math.abs(yawOff) < ON_TARGET_RADIANS && Math.abs(pitchOff) < ON_TARGET_RADIANS) {
        await page.mouse.down()
        await page.mouse.up()
        readyAt = Date.now() + RECOVERY_MS
        continue
      }
      pointer = { x: pointer.x - yawOff / RADIANS_PER_PIXEL, y: pointer.y - pitchOff / RADIANS_PER_PIXEL }
      await page.mouse.move(pointer.x, pointer.y)
      // A reading can come from before the frame that turns the view, so the next one must be a later one.
      await sceneOf(page)
    }
  } finally {
    await hold([])
  }
  await settleAt(page, stance)
  return true
}
