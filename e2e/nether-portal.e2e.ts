import { expect, type ConsoleMessage, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'
import { overworldToNether } from '@nerima-games/mc-worldgen'
import { BlockAxis, blockPosition } from '@nerima-games/mc-kernel'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { startWorld, travel } from './helpers/world'

const CATALOG_TAGS = catalogTags('nether-portal')

// Mirrors qa-fixtures.ts's QA_PORTAL_ANCHOR — the interior cell
// seedPortalArrivalIntoSolidGround (apps/web/main.ts) restores the player
// into and registers as the Overworld side of the crossing.
const QA_PORTAL_ANCHOR = blockPosition(BlockAxis(120), BlockAxis(65), BlockAxis(8))

type Dimension = 'overworld' | 'nether' | 'end'
type Position = Readonly<{ x: number; y: number; z: number }>
type GameplaySnapshot = Readonly<{
  dimension: Dimension
  pose: Readonly<{ feetPosition: Position }>
  fall: Readonly<{ grounded: boolean }>
}>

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

const snapshot = (page: Page): Promise<GameplaySnapshot> => callQa(page, 'gameplay.snapshot')

// The frame counter and the snapshot are read in ONE round trip, the same
// shape bow-projectile.e2e.ts's readGameplayWithFrames uses — split across
// two calls they can describe different frames, which would make
// waitForSimulationProgress's stall detection compare values that never
// coexisted.
const readGameplayWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

test('grounds the player after a Nether portal arrival lands inside solid ground', { tag: CATALOG_TAGS.concat('@ledger:worldgen/nether') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  // seedPortalArrivalIntoSolidGround registers the Nether side of the
  // crossing directly and force-sets it to solid stone through the whole
  // body height, so the arrival is deterministically embedded in rock
  // rather than depending on whatever the generator happens to produce at
  // the scaled destination — see the fixture's own comment in
  // apps/web/main.ts for why an UNDISCOVERED destination (which gets a
  // freshly built portal, frame included) would not exercise this defect
  // at all: the frame's own construction already guarantees footing.
  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedPortalArrivalIntoSolidGround')
  expect(seeded.dimension).toBe('overworld')

  // Portal dwell is four seconds of standing in the block before it fires.
  // QA_PORTAL_POSE floors to one of QA_PORTAL_LAYOUT's own interior cells,
  // so the player already starts inside it — no movement is needed, only
  // enough simulated time to cross the dwell threshold.
  const crossed = await waitForSimulationProgress(
    page,
    () => readGameplayWithFrames(page),
    (current) => current.dimension === 'nether',
    { description: 'Nether portal dwell completing the crossing' },
  )
  expect(crossed.dimension).toBe('nether')

  // Without ensureSafePortalLanding, an arrival embedded in solid rock is
  // neither grounded nor falling: the player's AABB starts the frame
  // already overlapping the block instead of crossing its boundary during
  // a step, so mc-physics's resolver never pushes it out and it never
  // settles on its own. Polling the simulated frame count rather than
  // wall-clock time (the same shape survival-combat.e2e.ts's footing test
  // uses) is what makes "corrected immediately" distinguishable from
  // "never corrected" without the assertion being load-sensitive.
  let grounded = false
  for (let poll = 0; poll < 200 && !grounded; poll += 1) {
    grounded = (await page.locator('#game-canvas').getAttribute('data-player-grounded')) === 'true'
    if (!grounded) await page.waitForTimeout(20)
  }
  expect(
    grounded,
    'the player should be grounded shortly after arriving on rock the fixture set solid',
  ).toBe(true)

  // "Landing a block or two from the arithmetic destination is fine;
  // landing across the map is not" is the standard this repair is held to.
  // seedPortalArrivalIntoSolidGround fills solid rock through the ENTIRE
  // vertical band ensureSafePortalLanding searches (not just a thin slab),
  // so there is deliberately no open pocket anywhere nearby for the search
  // to find — it must exhaust the search and fall back to carving a
  // landing at the arithmetic destination itself. That fallback is exact,
  // so the resulting position should match overworldToNether(QA_PORTAL_ANCHOR)
  // almost precisely rather than merely "nearby".
  const landed = await snapshot(page)
  const netherAnchor = overworldToNether(QA_PORTAL_ANCHOR)
  const horizontalDrift = Math.hypot(
    landed.pose.feetPosition.x - netherAnchor.x,
    landed.pose.feetPosition.z - netherAnchor.z,
  )
  expect(horizontalDrift).toBeLessThanOrEqual(1)
  expect(Math.abs(landed.pose.feetPosition.y - netherAnchor.y)).toBeLessThanOrEqual(1)

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

type FortressSnapshot = Readonly<{
  dimension: Dimension
  entities: ReadonlyArray<Readonly<{ kind: string }>>
  containerStorage: Readonly<{ containers: ReadonlyArray<Readonly<{ id: string; slots: ReadonlyArray<unknown> }>> }>
}>

test('spawns blazes and wither skeletons in a generated fortress', { tag: CATALOG_TAGS.concat('@ledger:worldgen/nether') }, async ({ page }) => {
  // Hard, for the largest hostile population: mobs of the open Nether take places from it too.
  await startWorld(page, `fortress-${crypto.randomUUID()}`, 'hard')
  // The east corridor of the fortress centred on (80, 159). A software renderer loads one chunk
  // around the player: from here that holds the chest and the spawner's marker, while the spawner
  // is more than 16 blocks away and stays asleep. Its blazes would fill the hostile population.
  // `enterNether` keeps the coordinates, and the same cell is solid rock in the Overworld, so the
  // player cannot fall first.
  await travel(page, { x: 100, z: 159, pose: { y: 49, yawRadians: 0, pitchRadians: 0 } })
  await callQa(page, 'gameplay.enterNether')

  const seen = new Set<string>()
  const chestOf = ({ containerStorage }: FortressSnapshot) =>
    containerStorage.containers.find(({ id }) => id === 'nether:80,49,160')
  const fortress = await waitForSimulationProgress(
    page,
    () => callQaWithFrames<FortressSnapshot>(page, 'gameplay.snapshot'),
    (current) => {
      for (const { kind } of current.entities) seen.add(kind)
      return seen.has('blaze') && seen.has('wither_skeleton') && chestOf(current) !== undefined
    },
    { description: 'fortress mobs spawning and its chest loading' },
  )

  expect(fortress.dimension).toBe('nether')
  expect(chestOf(fortress)?.slots.filter((slot) => slot !== null).length).toBeGreaterThan(0)
})
