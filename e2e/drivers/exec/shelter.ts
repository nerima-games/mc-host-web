import type { Page } from '@playwright/test'
import { BlockAxis, blockPosition } from '@nerima-games/mc-kernel'
import type { AutopilotObservation } from '@nerima-games/mx-gameplay'

import { lookAt } from '../input'
import { ensurePointerLock, feet, horizontalDistance, lookAtPoint, settleAt, walkTo, type Point } from '../navigate'
import { observe } from '../observe'
import { autopilotObservation, countOf } from './observation'
import { select } from './screen'
import { breakBlock, dig, shows } from './world'

type Scene = Readonly<{
  pose: Readonly<{ feetPosition: Point }>
  entities: ReadonlyArray<Readonly<{ kind: string; feetPosition: Point }>>
}>

/** A creeper lights its fuse three blocks from the feet, so one more keeps those above from doing so. */
const DEPTH = 4
/** A creeper that explodes this far from the workplace leaves it whole. */
const AWAY_FROM_WORKPLACE = 5
const PITCH_LIMIT = 1.5
/** mc-sim counts a day from midnight, so the sun rises a quarter into it. */
const DAWN = 0.25
const DUSK = 0.75
/** The sun takes about 20 seconds to burn a zombie; one in the shade or in water is not waited for longer than this. */
const LATEST_EXIT = 0.3
const BURNT_BY_DAY: ReadonlySet<string> = new Set(['zombie', 'zombie_villager', 'skeleton', 'stray', 'drowned'])
/** Mobs follow a player from here; zombies do from farther, but the sun takes those. */
const FOLLOWING = 16
const POLL_MS = 1_000
const NIGHT_TIMEOUT_MS = 6 * 60_000
const CLIMB_TIMEOUT_MS = 5_000
const COVER_TIMEOUT_MS = 3_000
const EXIT_TIMEOUT_MS = 60_000
const CREEPER_TIMEOUT_MS = 20_000

const timeOfDay = ({ time }: AutopilotObservation): number => (time.ticks % time.dayLengthTicks) / time.dayLengthTicks

const anyNear = async (page: Page, kinds: ReadonlySet<string>): Promise<boolean> => {
  const { pose, entities } = await observe<Scene>(page, 'gameplay.snapshot')
  return entities.some(({ kind, feetPosition }) => kinds.has(kind) && horizontalDistance(pose.feetPosition, feetPosition) <= FOLLOWING)
}

const waitUntil = async (page: Page, done: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await done()) return true
    await page.waitForTimeout(POLL_MS)
  }
  return false
}

const hold = async (page: Page, item: string): Promise<void> => {
  const { slots } = (await autopilotObservation(page)).storage.inventory
  const slotIndex = slots.findIndex((stack) => stack?.item === item)
  if (slotIndex === -1) throw new Error(`no ${item} to hold`)
  await select(page, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } })
  await ensurePointerLock(page)
}

/** Halfway first: `walkTo` turns with the key held when it has more than four blocks to go, and strays. */
const goTo = async (page: Page, spot: Point): Promise<void> => {
  const from = await feet(page)
  const halfway = { x: (from.x + spot.x) / 2, y: spot.y, z: (from.z + spot.z) / 2 }
  if (!(await walkTo(page, halfway)) || !(await walkTo(page, spot))) throw new Error('the way across the building place is blocked')
  await settleAt(page, spot)
}

const SIDES = [[0, -1], [0, 1], [-1, 0], [1, 0]] as const

/**
 * Puts the block in hand on top of the hole from inside, against the rim. `place` finds nothing to
 * put it against: it aims at blocks whose centre is in sight, and from down here those of the rim are not.
 */
const putOver = async (page: Page, cover: Point): Promise<boolean> => {
  for (const [dx, dz] of SIDES) {
    await lookAtPoint(page, { x: cover.x + 0.5 + dx * 0.51, y: cover.y + 0.5, z: cover.z + 0.5 + dz * 0.51 })
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    if (await waitUntil(page, async () => shows(await autopilotObservation(page), cover), COVER_TIMEOUT_MS)) return true
  }
  return false
}

/** Jumps and puts a block underneath, once. Clicks made before the player is high enough place nothing. */
const climb = async (page: Page): Promise<void> => {
  await hold(page, 'dirt')
  await lookAt(page, 0, -PITCH_LIMIT)
  const { x, y, z } = await feet(page)
  const under = { x: Math.floor(x), y: Math.round(y), z: Math.floor(z) }
  const deadline = Date.now() + CLIMB_TIMEOUT_MS
  await page.keyboard.down('Space')
  try {
    while (Date.now() < deadline && !shows(await autopilotObservation(page), under)) {
      await page.mouse.down({ button: 'right' })
      await page.mouse.up({ button: 'right' })
    }
  } finally {
    await page.keyboard.up('Space')
  }
}

/**
 * Sits out the night in a covered hole dug on the spot, and comes out once the sun has burnt the
 * undead. The dirt put underneath on the way up fills the hole again. By day it does nothing.
 */
export const shelter = async (page: Page): Promise<void> => {
  const arrival = timeOfDay(await autopilotObservation(page))
  if (arrival >= DAWN && arrival < DUSK) return
  await ensurePointerLock(page)
  const { x, y: ground, z } = await feet(page)
  const hole = { x: Math.floor(x) + 0.5, y: ground, z: Math.floor(z) + 0.5 }
  await settleAt(page, hole)
  await hold(page, 'diamond_pickaxe')
  await lookAt(page, 0, -PITCH_LIMIT)
  const bottom = hole.y - DEPTH
  if (!(await dig(page, ({ pose }) => pose.feetPosition.y < bottom + 0.5))) throw new Error('the hole was not dug')
  if (!(await waitUntil(page, async () => countOf(await autopilotObservation(page), 'dirt') >= DEPTH, CLIMB_TIMEOUT_MS))) {
    throw new Error('the dirt from the hole was not picked up')
  }
  await hold(page, 'dirt')
  const cover = blockPosition(BlockAxis(Math.floor(hole.x)), BlockAxis(Math.round(hole.y) - 1), BlockAxis(Math.floor(hole.z)))
  if (!(await putOver(page, cover))) throw new Error('the hole was not covered')

  const morning = await waitUntil(page, async () => {
    const now = timeOfDay(await autopilotObservation(page))
    return now >= DAWN && now < DUSK && (now >= LATEST_EXIT || !(await anyNear(page, BURNT_BY_DAY)))
  }, NIGHT_TIMEOUT_MS)
  if (!morning) throw new Error('the morning did not come')

  await hold(page, 'diamond_pickaxe')
  await lookAt(page, 0, PITCH_LIMIT)
  if (!(await dig(page, (seen) => !shows(seen, cover)))) throw new Error('the cover was not dug away')
  const deadline = Date.now() + EXIT_TIMEOUT_MS
  while ((await feet(page)).y < hole.y - 0.5) {
    if (Date.now() >= deadline) throw new Error('the player did not get out of the hole')
    if (countOf(await autopilotObservation(page), 'dirt') > 0) {
      await climb(page)
      continue
    }
    await hold(page, 'diamond_pickaxe')
    const { y } = await feet(page)
    await breakBlock(page, { _tag: 'Break', target: blockPosition(BlockAxis(cover.x + 1), BlockAxis(Math.round(y)), cover.z) })
  }
  const creeper: ReadonlySet<string> = new Set(['creeper'])
  if (!(await anyNear(page, creeper))) return
  // It comes for the player and explodes there rather than at the workplace.
  await goTo(page, { ...hole, z: hole.z + AWAY_FROM_WORKPLACE })
  await waitUntil(page, async () => !(await anyNear(page, creeper)), CREEPER_TIMEOUT_MS)
  await goTo(page, hole)
}
