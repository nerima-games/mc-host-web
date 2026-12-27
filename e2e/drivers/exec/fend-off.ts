import type { Page } from '@playwright/test'
import type { AutopilotObservation } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, feet, horizontalDistance, lookAtPoint, settleAt, walkTo } from '../navigate'
import { autopilotObservation } from './observation'
import { select } from './screen'

type Seen = AutopilotObservation['entities'][number]

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray'])
const ARCHERS: ReadonlySet<string> = new Set(['skeleton', 'stray'])

/** An attack reaches 3 blocks from the eyes, which are higher than the point aimed at. */
const SWING_REACH = 2.9
/** A zombie hurts from 1.5 blocks, so stepping back while the weapon recovers keeps most of its blows from landing. */
const STEP_BACK_WITHIN = 2.6
/** A diamond pickaxe swings 1.2 times a second; an earlier blow does less damage. */
const RECOVERY_TICKS = 17
const FIGHT_TIMEOUT_MS = 60_000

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
  const deadline = Date.now() + FIGHT_TIMEOUT_MS
  let readyTick = 0
  try {
    while (Date.now() < deadline) {
      const seen = await autopilotObservation(page)
      const nearest = nearestAttacker(seen)
      if (nearest === undefined) break
      const { mob, distance } = nearest
      if (seen.tick < readyTick) {
        if (distance < STEP_BACK_WITHIN) await page.keyboard.down('KeyS')
        else await page.keyboard.up('KeyS')
        continue
      }
      await page.keyboard.up('KeyS')
      if (distance > SWING_REACH) {
        // The others walk up by themselves, and the first blow is free when they do.
        if (ARCHERS.has(mob.kind)) await walkTo(page, mob.position, { within: SWING_REACH - 0.5, timeoutMs: 2_000 })
        continue
      }
      await lookAtPoint(page, { ...mob.position, y: mob.position.y + 0.7 })
      await page.mouse.down()
      await page.mouse.up()
      readyTick = seen.tick + RECOVERY_TICKS
    }
  } finally {
    await page.keyboard.up('KeyS')
  }
  if (await walkTo(page, stance)) await settleAt(page, stance)
  return true
}
