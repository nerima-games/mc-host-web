import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { Result } from 'effect'

import { anglesTo, ensurePointerLock, feet, horizontalDistance, settleAt, type Point } from '../navigate'
import { observe } from '../observe'
import { CLEAR, columnOf, evade, type Keys } from './footwork'
import { autopilotObservation } from './observation'
import { select } from './screen'

type Mob = Readonly<{ kind: string; feetPosition: Point }>
type Scene = Readonly<{
  pose: Readonly<{ feetPosition: Point; yawRadians: number; pitchRadians: number }>
  entities: ReadonlyArray<Mob>
}>

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray', 'witch'])
/** They hurt from a distance and do not come closer, so the player has to walk up to them. */
const KEEP_OFF: ReadonlySet<string> = new Set(['creeper', 'skeleton', 'stray', 'witch'])

const NEAR = 5
/** An attack reaches 3 blocks from the eyes, which are higher than the point aimed at. */
const SWING_REACH = 2.9
/** A diamond pickaxe swings 1.2 times a second; an earlier blow does less damage. */
const RECOVERY_MS = 850
const FIGHT_TIMEOUT_MS = 60_000
/** From here `settleAt` sneaks the rest: one stride is longer than what is left. */
const RETURNED = 1
const STALLED = 0.02
/** A mob that has not come closer for so long is not coming. */
const WAITED_MS = 700
const RADIANS_PER_PIXEL = 0.0022
/** Half the width of a zombie, seen from the end of the reach. */
const ON_TARGET_RADIANS = 0.1
/** Forwards is towards the target only once the view is roughly on it. */
const FACING_RADIANS = 0.5

const sceneOf = (page: Page): Promise<Scene> => observe<Scene>(page, 'gameplay.snapshot')

const attackersNear = ({ entities, pose }: Scene): ReadonlyArray<{ readonly mob: Mob; readonly distance: number }> =>
  entities
    .filter(({ kind }) => ATTACKERS.has(kind))
    .map((mob) => ({ mob, distance: horizontalDistance(pose.feetPosition, mob.feetPosition) }))
    .filter(({ mob, distance }) => distance <= NEAR && Math.abs(mob.feetPosition.y - pose.feetPosition.y) <= NEAR)
    .sort((a, b) => a.distance - b.distance)

/** Once the portal is lit, going through it is the way out. */
const seesPortal = async (page: Page): Promise<boolean> =>
  (await autopilotObservation(page)).blocks.some(({ block }) => Result.getOrThrow(blockTypeOfId(block)) === 'nether_portal')

/**
 * Fights the mobs nearby with the pickaxe and goes back to where the player stood, turning round
 * for a mob that comes near on the way. The autopilot builds without watching for mobs, and a
 * night brings them while it does.
 * Returns whether there was a fight, after which the item in hand is another one.
 */
export const fendOff = async (page: Page): Promise<boolean> => {
  if (attackersNear(await sceneOf(page)).length === 0 || await seesPortal(page)) return false
  const stance = await feet(page)
  const { blocks, storage } = await autopilotObservation(page)
  // The builder faces what it builds, so this is the view that shows it.
  const walls = new Set(blocks.filter(({ position: { y } }) => y >= Math.floor(stance.y) && y <= Math.floor(stance.y) + 1).map(({ position }) => columnOf(position)))
  const slotIndex = storage.inventory.slots.findIndex((stack) => stack?.item === 'diamond_pickaxe')
  if (slotIndex !== -1) await select(page, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } })
  await ensurePointerLock(page)
  // `lookAt` first brings the pointer back to the middle, which turns the view away and takes as
  // long as the weapon needs to recover. Here the pointer keeps following the mob instead.
  let pointer = { x: 640, y: 360 }
  await page.mouse.move(pointer.x, pointer.y)
  await sceneOf(page)
  let held: Keys = []
  const hold = async (keys: Keys): Promise<void> => {
    for (const key of held) if (!keys.includes(key)) await page.keyboard.up(key)
    for (const key of keys) if (!held.includes(key)) await page.keyboard.down(key)
    held = keys
  }
  const deadline = Date.now() + FIGHT_TIMEOUT_MS
  let readyAt = 0
  let previous = stance
  let closest = Infinity
  let closerAt = Date.now()
  try {
    while (Date.now() < deadline) {
      const scene = await sceneOf(page)
      const { feetPosition: here, yawRadians, pitchRadians } = scene.pose
      const attackers = attackersNear(scene)
      const nearest = attackers[0]
      if (nearest === undefined && horizontalDistance(here, stance) <= RETURNED) break
      const aim = nearest === undefined
        ? { yaw: anglesTo(here, stance).yaw, pitch: 0 }
        : anglesTo(here, { ...nearest.mob.feetPosition, y: nearest.mob.feetPosition.y + 0.7 })
      const yawOff = Math.atan2(Math.sin(aim.yaw - yawRadians), Math.cos(aim.yaw - yawRadians))
      const pitchOff = aim.pitch - pitchRadians
      const stalled = held.length > 0 && horizontalDistance(previous, here) < STALLED
      previous = here
      const recovering = Date.now() < readyAt
      const facing = Math.abs(yawOff) <= FACING_RADIANS
      if (recovering || nearest === undefined || nearest.distance < closest - STALLED) {
        closest = nearest?.distance ?? Infinity
        closerAt = Date.now()
      }
      const comes = nearest !== undefined && !KEEP_OFF.has(nearest.mob.kind) && Date.now() - closerAt < WAITED_MS
      // Two within reach hurt more than one blow is worth, so the player leaves even with the weapon ready.
      const crowded = attackers[1] !== undefined && attackers[1].distance < SWING_REACH
      if (nearest !== undefined && (recovering || !facing || crowded) && nearest.distance < CLEAR) {
        await hold(evade(here, yawRadians, attackers.map(({ mob }) => mob.feetPosition), stance, walls, stalled ? held : []))
      } else if (facing && (nearest === undefined || (!recovering && !comes && nearest.distance > SWING_REACH))) {
        await hold(stalled ? ['KeyW', 'Space'] : ['KeyW'])
      } else {
        await hold([])
      }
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
