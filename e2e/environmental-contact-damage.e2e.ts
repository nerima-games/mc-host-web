import { expect, type ConsoleMessage, type Page } from '@playwright/test'
import { blockIdOf, EntityHealthPoints } from '@nerima-games/mc-kernel'
import { HungerPoints } from '@nerima-games/mc-sim'
import { StatusEffectStateSchema } from '@nerima-games/mx-gameplay'
import { Option, Schema } from 'effect'
import { catalogTags, test } from './catalog/cases/measured'
import { openSave } from './catalog/exec/sky-scene'

import { holdFrames } from './helpers/frame-step'
import { callQa, callQaWithFrames } from './helpers/qa'
import { foodTimerSpentSecs, minimumHealCostSecs, regenerationHeals, type NutritionSnapshot } from './helpers/regeneration'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { FIXED_TICK_SECS, HOST_MAX_CATCH_UP_TICKS, ticksBetween } from './helpers/ticks'

const CATALOG_TAGS = catalogTags('environmental-contact-damage')

const PLAYER_HALF_WIDTH = 0.3
const PLAYER_HEIGHT = 1.8
const PHYSICS_CONTACT_EPSILON = 1e-9
// Before the first simulated second, so any hit counts as later.
const NEVER_DAMAGED = -1

type Position = { readonly x: number; readonly y: number; readonly z: number }
type EnvironmentalContactCell = {
  readonly position: Position
  readonly block: 'lava' | 'cactus'
  readonly contactDamage: number
}
type GameplaySnapshot = {
  readonly pose: { readonly feetPosition: Position }
  readonly vitals: NutritionSnapshot & {
    readonly healthPoints: number
    readonly lastDamageCause?: string
  }
  readonly dead: boolean
  readonly environmentalContact: {
    readonly simulationElapsedSecs: number
    readonly lastDamageElapsedSecs: number | null
    readonly cells: ReadonlyArray<EnvironmentalContactCell>
  }
}
type PageFaults = {
  readonly consoleErrors: ReadonlyArray<string>
  readonly pageErrors: ReadonlyArray<string>
}

const watchForFaults = (page: Page): PageFaults => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error: Error) => pageErrors.push(`${error.name}: ${error.message}`))
  return { consoleErrors, pageErrors }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const overlapsPlayerAabb = (
  feetPosition: Position,
  cellPosition: Position,
): boolean => {
  const playerMin = {
    x: feetPosition.x - PLAYER_HALF_WIDTH,
    y: feetPosition.y,
    z: feetPosition.z - PLAYER_HALF_WIDTH,
  }
  const playerMax = {
    x: feetPosition.x + PLAYER_HALF_WIDTH,
    y: feetPosition.y + PLAYER_HEIGHT,
    z: feetPosition.z + PLAYER_HALF_WIDTH,
  }
  return playerMin.x < cellPosition.x + 1
    && playerMax.x > cellPosition.x
    && playerMin.y < cellPosition.y + 1
    && playerMax.y > cellPosition.y
    && playerMin.z < cellPosition.z + 1
    && playerMax.z > cellPosition.z
}

const intervalOverlap = (
  minA: number,
  maxA: number,
  minB: number,
  maxB: number,
): number => Math.min(maxA, maxB) - Math.max(minA, minB)

const intervalGap = (
  minA: number,
  maxA: number,
  minB: number,
  maxB: number,
): number => Math.max(minB - maxA, minA - maxB, 0)

const touchesCactusHorizontalSide = (
  feetPosition: Position,
  cellPosition: Position,
): boolean => {
  const minX = feetPosition.x - PLAYER_HALF_WIDTH
  const maxX = feetPosition.x + PLAYER_HALF_WIDTH
  const minY = feetPosition.y
  const maxY = feetPosition.y + PLAYER_HEIGHT
  const minZ = feetPosition.z - PLAYER_HALF_WIDTH
  const maxZ = feetPosition.z + PLAYER_HALF_WIDTH
  const overlapsY =
    intervalOverlap(minY, maxY, cellPosition.y, cellPosition.y + 1) >
    PHYSICS_CONTACT_EPSILON
  const overlapsX =
    intervalOverlap(minX, maxX, cellPosition.x, cellPosition.x + 1) >
    PHYSICS_CONTACT_EPSILON
  const overlapsZ =
    intervalOverlap(minZ, maxZ, cellPosition.z, cellPosition.z + 1) >
    PHYSICS_CONTACT_EPSILON

  return overlapsY && (
    (intervalGap(minX, maxX, cellPosition.x, cellPosition.x + 1) <=
      PHYSICS_CONTACT_EPSILON && overlapsZ) ||
    (intervalGap(minZ, maxZ, cellPosition.z, cellPosition.z + 1) <=
      PHYSICS_CONTACT_EPSILON && overlapsX)
  )
}

const expectRealContacts = (current: GameplaySnapshot): void => {
  expect(current.environmentalContact.cells.length).toBeGreaterThan(0)
  for (const cell of current.environmentalContact.cells) {
    if (cell.block === 'lava') {
      expect(overlapsPlayerAabb(current.pose.feetPosition, cell.position)).toBe(true)
    } else {
      expect(touchesCactusHorizontalSide(current.pose.feetPosition, cell.position)).toBe(true)
    }
  }
}

test('applies cactus damage on the first normal-physics side contact', { tag: CATALOG_TAGS }, async ({
  page,
}) => {
  const faults = watchForFaults(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedCactusApproach')
  expect(seeded.vitals.healthPoints).toBe(20)
  expect(seeded.environmentalContact.cells).toEqual([])

  await page.keyboard.down('KeyD')
  try {
    // Contact damage lands after the physics step registers the overlap on
    // a simulated frame, not instantly on keydown — see
    // waitForSimulationProgress.
    await waitForSimulationProgress(
      page,
      () => snapshotWithFrames(page),
      (current) => (
        current.environmentalContact.cells.some(({ block }) => block === 'cactus')
        && current.vitals.healthPoints === 19
      ),
      { description: 'cactus first-contact damage' },
    )
  } finally {
    await page.keyboard.up('KeyD')
  }
  const contacted = await snapshot(page)
  const cactus = contacted.environmentalContact.cells.find(({ block }) => block === 'cactus')
  expect(cactus).toBeDefined()
  // This value is a regression guard FOR per-shape collision, not a weakened
  // check: under full-cube collision the player stops at the cell's nominal
  // face and this is false; under a cactus's real registry shape (inset one
  // sixteenth on X and Z — main.ts's `blockPropertiesAt`) the collidable
  // surface sits one sixteenth inside that face, so a player stopped against
  // it legitimately overlaps the nominal 1x1x1 cell by that same sixteenth
  // (measured: 0.0625). Revert the per-shape migration and this goes red.
  // It is still not immersion: touchesCactusHorizontalSide below is what
  // actually distinguishes a side touch (this test) from being inside the
  // cell, the way lava's overlap check (this file, above) does for a block a
  // player is meant to stand IN — that assertion is unchanged.
  expect(overlapsPlayerAabb(contacted.pose.feetPosition, cactus!.position)).toBe(true)
  expect(touchesCactusHorizontalSide(contacted.pose.feetPosition, cactus!.position)).toBe(true)
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('resets lava cadence and preserves its half-second repeat interval', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  // One frame per read: a read that spanned two could hold two hits and skip the
  // health value a wait below looks for.
  const runNextFrame = await holdFrames(page)
  await runNextFrame()
  const { frames: seededFrames, value: seeded } = await callQaWithFrames<GameplaySnapshot>(page, 'gameplay.seedDuplicateLavaContact')
  expect(seeded.environmentalContact.cells).toHaveLength(2)
  expect(seeded.environmentalContact.cells).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ block: 'lava', contactDamage: 4 }),
      expect.objectContaining({ block: 'lava', contactDamage: 4 }),
    ]),
  )
  expectRealContacts(seeded)

  const trackContact = (initial: GameplaySnapshot, initialFrames: number) => {
    let previous = initial
    let previousFrames = initialFrames
    let hits = 0
    return async () => {
      await runNextFrame()
      const current = await snapshotWithFrames(page)
      const value = current.value
      expect(value.pose.feetPosition.x).toBe(initial.pose.feetPosition.x)
      expect(value.pose.feetPosition.z).toBe(initial.pose.feetPosition.z)
      expect(current.frames).toBe(previousFrames + 1)
      // The cadence fires at >= 10 ticks (0.5 s) after the previous hit, so a
      // read that spans one frame holds at most one hit, which is what the
      // `hits` accounting below relies on.
      const elapsedSecs = value.environmentalContact.simulationElapsedSecs
        - previous.environmentalContact.simulationElapsedSecs
      const elapsedTicks = ticksBetween(
        previous.environmentalContact.simulationElapsedSecs,
        value.environmentalContact.simulationElapsedSecs,
      )
      expect(elapsedSecs).toBeCloseTo(elapsedTicks * FIXED_TICK_SECS, 9)
      expect(elapsedTicks).toBeGreaterThanOrEqual(0)
      expect(elapsedTicks).toBeLessThanOrEqual(HOST_MAX_CATCH_UP_TICKS)
      const lastDamageAt = value.environmentalContact.lastDamageElapsedSecs ?? NEVER_DAMAGED
      const previousDamageAt = previous.environmentalContact.lastDamageElapsedSecs ?? NEVER_DAMAGED
      expect(lastDamageAt).toBeGreaterThanOrEqual(previousDamageAt)
      if (lastDamageAt > previousDamageAt) hits += 1
      const heals = regenerationHeals(initial.vitals, value.vitals)
      const previousHeals = regenerationHeals(initial.vitals, previous.vitals)
      expect(heals).toBeGreaterThanOrEqual(previousHeals)
      expect(heals).toBeCloseTo(Math.round(heals), 5)
      expect(foodTimerSpentSecs(previous.vitals, value.vitals, elapsedSecs))
        .toBeGreaterThanOrEqual(minimumHealCostSecs(heals - previousHeals))
      expect(value.vitals.healthPoints - heals).toBe(20 - 4 * hits)
      previous = value
      previousFrames = current.frames
      return { frames: current.frames, value: { snapshot: value, adjustedHealth: value.vitals.healthPoints - heals } }
    }
  }

  // Lava damage repeats on a simulated cadence — see
  // waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    trackContact(seeded, seededFrames),
    (current) => current.adjustedHealth === 16,
    { description: 'lava contact damage' },
  )
  const { frames: reseededFrames, value: reseeded } = await callQaWithFrames<GameplaySnapshot>(page, 'gameplay.seedDuplicateLavaContact')
  expect(reseeded.vitals.healthPoints).toBe(20)
  expect(reseeded.environmentalContact.lastDamageElapsedSecs).toBeNull()
  const readResetContact = trackContact(reseeded, reseededFrames)

  const resetContact = await waitForSimulationProgress(
    page,
    readResetContact,
    (current) => current.adjustedHealth === 16,
    { description: 'lava contact damage after reset' },
  )
  const afterResetDamage = resetContact.snapshot
  const resetDamageElapsedSecs = afterResetDamage.environmentalContact.lastDamageElapsedSecs
  expect(resetDamageElapsedSecs).not.toBeNull()
  expect(resetDamageElapsedSecs! - reseeded.environmentalContact.simulationElapsedSecs)
    .toBeGreaterThanOrEqual(0)
  expect(resetDamageElapsedSecs! - reseeded.environmentalContact.simulationElapsedSecs)
    .toBeLessThan(0.15)

  const secondContact = await waitForSimulationProgress(
    page,
    readResetContact,
    (current) => current.adjustedHealth === 12,
    { description: 'second lava contact damage tick' },
  )
  const afterSecondDamage = secondContact.snapshot
  const secondDamageElapsedSecs = afterSecondDamage.environmentalContact.lastDamageElapsedSecs
  expect(secondDamageElapsedSecs).not.toBeNull()
  expect(secondDamageElapsedSecs! - resetDamageElapsedSecs!).toBeGreaterThanOrEqual(0.5)
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('keeps running while fire resistance takes every lava hit', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)
  const lava = Option.getOrThrow(blockIdOf('lava'))
  const stone = Option.getOrThrow(blockIdOf('stone'))
  // A stone well as deep as the player is tall. Lava does not hold a player up, so its floor does.
  const well = [200, 201].flatMap((y) => [
    [8, y, 8, lava] as const,
    ...([[7, 8], [9, 8], [8, 7], [8, 9]] as const).map(([x, z]) => [x, y, z, stone] as const),
  ])
  await openSave(page, [], {
    blocks: [[8, 199, 8, stone], ...well],
    feetPosition: { x: 8.5, y: 200, z: 8.5 },
    ticks: 6000,
    vitals: { healthPoints: EntityHealthPoints(20), hungerPoints: HungerPoints(20) },
    statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({
      effects: [{ type: 'fire_resistance', amplifier: 0, remainingSecs: 60, pulseClockSecs: 0 }],
    }),
  })

  const lastHitSecs = async (after: number, description: string): Promise<number> => {
    const { environmentalContact } = await waitForSimulationProgress(
      page,
      () => snapshotWithFrames(page),
      (current) => (current.environmentalContact.lastDamageElapsedSecs ?? Number.NEGATIVE_INFINITY) >= after,
      { description },
    )
    return environmentalContact.lastDamageElapsedSecs!
  }
  const firstHitSecs = await lastHitSecs(0, 'first lava contact under fire resistance')
  await lastHitSecs(firstHitSecs + 1, 'lava contact a second later under fire resistance')

  const survived = await snapshot(page)
  expect(survived.environmentalContact.cells.map(({ block }) => block)).toContain('lava')
  expect(survived.vitals.healthPoints).toBe(20)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect(faults.pageErrors).toEqual([])
})

test('uses only the strongest simultaneous contact and preserves the lethal cause', { tag: CATALOG_TAGS }, async ({
  page,
}) => {
  const faults = watchForFaults(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedLethalMixedContact')
  expect(seeded.vitals.healthPoints).toBe(4)
  expect(seeded.environmentalContact.cells.map(({ block }) => block).sort()).toEqual([
    'cactus',
    'lava',
  ])
  expectRealContacts(seeded)

  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.dead,
    { description: 'lethal contact damage' },
  )
  const dead = await snapshot(page)
  expect(dead.vitals.healthPoints).toBe(0)
  expect(dead.vitals.lastDamageCause).toBe('lava')
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})
