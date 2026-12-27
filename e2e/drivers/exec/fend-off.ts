import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { Result } from 'effect'

import { lookAt } from '../input'
import { anglesTo, ensurePointerLock, feet, horizontalDistance, settleAt, type Point } from '../navigate'
import { observe } from '../observe'
import { autopilotObservation, countOf } from './observation'
import { select } from './screen'

type Mob = Readonly<{ kind: string; feetPosition: Point }>
type Scene = Readonly<{
  pose: Readonly<{ feetPosition: Point; yawRadians: number; pitchRadians: number }>
  entities: ReadonlyArray<Mob>
}>

/** The mobs of an Overworld night that attack a player on sight. */
const ATTACKERS: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'husk', 'drowned', 'creeper', 'spider', 'skeleton', 'stray'])

/** Zombies hurt within 1.5 blocks from feet to feet, so none of them reaches a player two blocks up. */
const PILLAR_BLOCKS = 2
/** What the pillar is made of. Dug floor comes first, because obsidian takes nine seconds to take back. */
const PILLAR_ITEMS = ['dirt', 'obsidian'] as const
const NEAR = 5
/** From the eyes to the nearest part of the mob is 3 blocks at most; this is from feet to feet, seen from the pillar. */
const SWING_WITHIN = 2.5
/** A diamond pickaxe swings 1.2 times a second; an earlier blow does less damage. */
const RECOVERY_MS = 850
const FIGHT_TIMEOUT_MS = 60_000
const CLIMB_TIMEOUT_MS = 5_000
const DESCENT_TIMEOUT_MS = 30_000
const PICKUP_TIMEOUT_MS = 3_000
const RADIANS_PER_PIXEL = 0.0022
const ON_TARGET_RADIANS = 0.1
const STRAIGHT_DOWN = -1.5

const sceneOf = (page: Page): Promise<Scene> => observe<Scene>(page, 'gameplay.snapshot')

const nearestAttacker = ({ entities, pose }: Scene): { readonly mob: Mob; readonly distance: number } | undefined =>
  entities
    .filter(({ kind }) => ATTACKERS.has(kind))
    .map((mob) => ({ mob, distance: horizontalDistance(pose.feetPosition, mob.feetPosition) }))
    .filter(({ mob, distance }) => distance <= NEAR && Math.abs(mob.feetPosition.y - pose.feetPosition.y) <= NEAR)
    .sort((a, b) => a.distance - b.distance)[0]

const hold = async (page: Page, items: ReadonlyArray<string>): Promise<string | undefined> => {
  const { slots } = (await autopilotObservation(page)).storage.inventory
  const item = items.find((candidate) => slots.some((stack) => stack?.item === candidate))
  if (item === undefined) return undefined
  await select(page, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((stack) => stack?.item === item) } })
  await ensurePointerLock(page)
  return item
}

/** Jumps and puts a block underneath, once. Clicks made before the player is high enough place nothing. */
const climb = async (page: Page): Promise<boolean> => {
  const item = await hold(page, PILLAR_ITEMS)
  if (item === undefined) return false
  const { x, y, z } = await feet(page)
  const deadline = Date.now() + CLIMB_TIMEOUT_MS
  await page.keyboard.down('Space')
  try {
    while (Date.now() < deadline) {
      await page.mouse.down({ button: 'right' })
      await page.mouse.up({ button: 'right' })
      const { blocks } = await autopilotObservation(page)
      if (blocks.some(({ position }) => position.x === Math.floor(x) && position.y === Math.round(y) && position.z === Math.floor(z))) return true
    }
    return false
  } finally {
    await page.keyboard.up('Space')
  }
}

/** Digs away the block underfoot until the player is back on the ground, and waits for the blocks to come back. */
const descend = async (page: Page, ground: number, items: number): Promise<void> => {
  const deadline = Date.now() + DESCENT_TIMEOUT_MS
  while (Date.now() < deadline) {
    const from = (await feet(page)).y
    if (from < ground + 0.5) break
    await lookAt(page, 0, STRAIGHT_DOWN)
    await page.mouse.down()
    while (Date.now() < deadline && (await feet(page)).y > from - 0.5) await page.waitForTimeout(50)
    await page.mouse.up()
  }
  const collected = Date.now() + PICKUP_TIMEOUT_MS
  while (Date.now() < collected && await pillarItems(page) < items) await page.waitForTimeout(100)
}

const pillarItems = async (page: Page): Promise<number> => {
  const seen = await autopilotObservation(page)
  return PILLAR_ITEMS.reduce((sum, item) => sum + countOf(seen, item), 0)
}

/** Once the portal is lit, going through it is the way out, and a pillar could put it out. */
const seesPortal = async (page: Page): Promise<boolean> =>
  (await autopilotObservation(page)).blocks.some(({ block }) => Result.getOrThrow(blockTypeOfId(block)) === 'nether_portal')

/** The pointer keeps following the mob: `lookAt` turns the view away first and takes as long as a blow. */
const strikeAll = async (page: Page): Promise<void> => {
  let pointer = { x: 640, y: 360 }
  await page.mouse.move(pointer.x, pointer.y)
  await sceneOf(page)
  const deadline = Date.now() + FIGHT_TIMEOUT_MS
  let struckAt = 0
  while (Date.now() < deadline) {
    const scene = await sceneOf(page)
    const nearest = nearestAttacker(scene)
    if (nearest === undefined) return
    const { feetPosition, kind } = nearest.mob
    // The upper part of the body: the pillar hides what is close to its foot.
    const aim = anglesTo(scene.pose.feetPosition, { ...feetPosition, y: feetPosition.y + (kind === 'spider' ? 0.7 : 1.6) })
    const yawOff = Math.atan2(Math.sin(aim.yaw - scene.pose.yawRadians), Math.cos(aim.yaw - scene.pose.yawRadians))
    const pitchOff = aim.pitch - scene.pose.pitchRadians
    if (nearest.distance <= SWING_WITHIN && Date.now() - struckAt >= RECOVERY_MS
      && Math.abs(yawOff) < ON_TARGET_RADIANS && Math.abs(pitchOff) < ON_TARGET_RADIANS) {
      await page.mouse.down()
      await page.mouse.up()
      struckAt = Date.now()
      continue
    }
    pointer = { x: pointer.x - yawOff / RADIANS_PER_PIXEL, y: pointer.y - pitchOff / RADIANS_PER_PIXEL }
    await page.mouse.move(pointer.x, pointer.y)
    // A reading can come from before the frame that turns the view, so the next one must be a later one.
    await sceneOf(page)
  }
}

/**
 * Climbs two blocks out of the reach of the mobs nearby, strikes them from there with the pickaxe,
 * takes the blocks back and returns to the spot. The autopilot builds without watching for mobs,
 * and a night brings them while it does.
 * Returns whether there was a fight, after which the item in hand is another one.
 */
export const fendOff = async (page: Page): Promise<boolean> => {
  if (nearestAttacker(await sceneOf(page)) === undefined || await seesPortal(page)) return false
  const stance = await feet(page)
  const items = await pillarItems(page)
  await ensurePointerLock(page)
  await lookAt(page, 0, STRAIGHT_DOWN)
  for (let block = 0; block < PILLAR_BLOCKS; block += 1) if (!(await climb(page))) break
  await hold(page, ['diamond_pickaxe'])
  await strikeAll(page)
  await descend(page, stance.y, items)
  await settleAt(page, stance)
  return true
}
