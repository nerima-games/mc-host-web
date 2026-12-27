import type { Page } from '@playwright/test'
import type { AutopilotObservation } from '@nerima-games/mx-gameplay'

import { anglesTo, ensurePointerLock, feet, horizontalDistance, settleAt } from '../navigate'
import { autopilotObservation } from './observation'
import { select } from './screen'

type Seen = AutopilotObservation['entities'][number]

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray'])
const ARCHERS: ReadonlySet<string> = new Set(['skeleton', 'stray'])

/** An attack reaches 3 blocks from the eyes, which are higher than the point aimed at. */
const SWING_REACH = 2.9
/** A zombie hurts from 1.5 blocks, so stepping back while the weapon recovers keeps most of its blows from landing. */
const STEP_BACK_WITHIN = SWING_REACH
/** Farther off, a ledge takes the mob out of sight and other mobs come near, so the player stands and fights there. */
const LEASH = 6
/** From here `settleAt` sneaks the rest: one stride is longer than what is left. */
const RETURNED = 1
const STALLED = 0.02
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
 * Fights the mobs in sight with the pickaxe and goes back to where the player stood, turning round
 * for a mob that comes into sight again on the way. The autopilot builds without watching for
 * mobs, and a night brings them while it does.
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
  let previous = stance
  const turn = async (yawOff: number, pitchOff: number): Promise<void> => {
    pointer = { x: pointer.x - yawOff / RADIANS_PER_PIXEL, y: pointer.y - pitchOff / RADIANS_PER_PIXEL }
    await page.mouse.move(pointer.x, pointer.y)
    // A reading can come from before the frame that turns the view, so the next one must be a later one.
    await feet(page)
  }
  try {
    while (Date.now() < deadline) {
      const seen = await autopilotObservation(page)
      const here = seen.pose.feetPosition
      const nearest = nearestAttacker(seen)
      const away = horizontalDistance(here, stance)
      if (nearest === undefined && away <= RETURNED) break
      const aim = nearest === undefined
        ? { yaw: anglesTo(here, stance).yaw, pitch: 0 }
        : anglesTo(here, { ...nearest.mob.position, y: nearest.mob.position.y + 0.7 })
      const yawOff = Math.atan2(Math.sin(aim.yaw - seen.pose.yawRadians), Math.cos(aim.yaw - seen.pose.yawRadians))
      const pitchOff = aim.pitch - seen.pose.pitchRadians
      if (nearest === undefined) {
        const stalled = held.includes('KeyW') && horizontalDistance(previous, here) < STALLED
        previous = here
        await hold(Math.abs(yawOff) > FACING_RADIANS ? [] : stalled ? ['KeyW', 'Space'] : ['KeyW'])
        await turn(yawOff, pitchOff)
        continue
      }
      const { mob, distance } = nearest
      const recovering = seen.tick < readyTick
      if (Math.abs(yawOff) > FACING_RADIANS) await hold([])
      else if (recovering && distance < STEP_BACK_WITHIN && away < LEASH) await hold(['KeyS'])
      // The others walk up by themselves, and the first blow is free when they do.
      else if (ARCHERS.has(mob.kind) && distance > SWING_REACH) await hold(['KeyW', 'Space'])
      else await hold([])
      if (!recovering && distance <= SWING_REACH && Math.abs(yawOff) < ON_TARGET_RADIANS && Math.abs(pitchOff) < ON_TARGET_RADIANS) {
        await page.mouse.down()
        await page.mouse.up()
        readyTick = seen.tick + RECOVERY_TICKS
        continue
      }
      await turn(yawOff, pitchOff)
    }
  } finally {
    await hold([])
  }
  await settleAt(page, stance)
  return true
}
