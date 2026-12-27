import type { Page } from '@playwright/test'
import type { AutopilotObservation } from '@nerima-games/mx-gameplay'

import { anglesTo, ensurePointerLock, feet, horizontalDistance, settleAt, walkTo } from '../navigate'
import { autopilotObservation } from './observation'
import { select } from './screen'

type Seen = AutopilotObservation['entities'][number]

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray'])
const ARCHERS: ReadonlySet<string> = new Set(['skeleton', 'stray'])

/** An attack reaches 3 blocks from the eyes, which are higher than the point aimed at. */
const SWING_REACH = 2.9
/**
 * A zombie hurts from 1.5 blocks and walks 2.5 blocks a second. Stepping back beyond the reach while
 * the weapon recovers leaves it most of a second to walk, which a slow reading does not use up.
 */
const STEP_BACK_WITHIN = 3.8
/** A diamond pickaxe swings 1.2 times a second; an earlier blow does less damage. */
const RECOVERY_TICKS = 17
const FIGHT_TIMEOUT_MS = 60_000
const RADIANS_PER_PIXEL = 0.0022
/** Half the width of a zombie, seen from the end of the reach. */
const ON_TARGET_RADIANS = 0.1
/** Backwards is away from the mob only once the view is roughly on it. */
const FACING_RADIANS = 0.5

const nearestAttacker = ({ entities, pose }: AutopilotObservation): { readonly mob: Seen; readonly distance: number } | undefined =>
  entities
    .filter(({ kind }) => ATTACKERS.has(kind))
    .map((mob) => ({ mob, distance: horizontalDistance(pose.feetPosition, mob.position) }))
    .sort((a, b) => a.distance - b.distance)[0]

/**
 * Fights the mobs in sight with the pickaxe, then goes back to where the player stood. The
 * autopilot builds without watching for mobs, and a night brings them while it does.
 * Returns whether there was a fight, after which the item in hand is another one.
 */
export const fendOff = async (page: Page): Promise<boolean> => {
  const start = await autopilotObservation(page)
  if (nearestAttacker(start) === undefined) return false
  const stance = await feet(page)
  const slotIndex = start.storage.inventory.slots.findIndex((stack) => stack?.item === 'diamond_pickaxe')
  if (slotIndex !== -1) await select(page, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } })
  await ensurePointerLock(page)
  // `lookAt` first brings the pointer back to the middle, which turns the view away and takes as
  // long as the weapon needs to recover. Here the pointer keeps following the mob instead.
  let pointer = { x: 640, y: 360 }
  await page.mouse.move(pointer.x, pointer.y)
  await feet(page)
  let held: ReadonlyArray<string> = []
  const hold = async (keys: ReadonlyArray<string>): Promise<void> => {
    for (const key of held) if (!keys.includes(key)) await page.keyboard.up(key)
    for (const key of keys) if (!held.includes(key)) await page.keyboard.down(key)
    held = keys
  }
  const deadline = Date.now() + FIGHT_TIMEOUT_MS
  let readyTick = 0
  try {
    while (Date.now() < deadline) {
      const seen = await autopilotObservation(page)
      const nearest = nearestAttacker(seen)
      if (nearest === undefined) break
      const { mob, distance } = nearest
      const aim = anglesTo(seen.pose.feetPosition, { ...mob.position, y: mob.position.y + 0.7 })
      const yawOff = Math.atan2(Math.sin(aim.yaw - seen.pose.yawRadians), Math.cos(aim.yaw - seen.pose.yawRadians))
      const pitchOff = aim.pitch - seen.pose.pitchRadians
      const recovering = seen.tick < readyTick
      if (Math.abs(yawOff) > FACING_RADIANS) await hold([])
      else if (recovering && distance < STEP_BACK_WITHIN) await hold(['KeyS'])
      // The others walk up by themselves, and the first blow is free when they do.
      else if (ARCHERS.has(mob.kind) && distance > SWING_REACH) await hold(['KeyW', 'Space'])
      else await hold([])
      if (!recovering && distance <= SWING_REACH && Math.abs(yawOff) < ON_TARGET_RADIANS && Math.abs(pitchOff) < ON_TARGET_RADIANS) {
        await page.mouse.down()
        await page.mouse.up()
        readyTick = seen.tick + RECOVERY_TICKS
        continue
      }
      pointer = { x: pointer.x - yawOff / RADIANS_PER_PIXEL, y: pointer.y - pitchOff / RADIANS_PER_PIXEL }
      await page.mouse.move(pointer.x, pointer.y)
      // A reading can come from before the frame that turns the view, so the next one must be a later one.
      await feet(page)
    }
  } finally {
    await hold([])
  }
  if (await walkTo(page, stance)) await settleAt(page, stance)
  return true
}
