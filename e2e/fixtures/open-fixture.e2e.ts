import { expect, test, type Page } from '@playwright/test'

import { observe } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'
import type { FixtureId } from '../../scripts/fixtures/build'

type Snapshot = {
  readonly mode: string
  readonly dimension: string
  readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
  readonly inventory: { readonly slots: ReadonlyArray<null | { readonly item?: string; readonly itemId?: string; readonly count: number }> }
  readonly entities: ReadonlyArray<{ readonly kind: string }>
  readonly villagers: ReadonlyArray<unknown>
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const stateChangingQaCommands = (page: Page): Promise<number | undefined> =>
  page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)

const inventoryCounts = (value: Snapshot): Readonly<Record<string, number>> => {
  const counts: Record<string, number> = {}
  for (const slot of value.inventory.slots) {
    if (slot === null) continue
    const item = slot.item ?? slot.itemId ?? 'unknown'
    counts[item] = (counts[item] ?? 0) + slot.count
  }
  return counts
}

const kindCounts = (value: Snapshot): Readonly<Record<string, number>> => {
  const counts: Record<string, number> = {}
  for (const { kind } of value.entities) counts[kind] = (counts[kind] ?? 0) + 1
  return counts
}

// The stage is chunk (7, -1); its pad is levelled to y 67, so a standing player is at y 68.
const STAGE_STANDING_Y = 68

const openAndCountQa = async (page: Page, id: FixtureId, testInfo: Parameters<Parameters<typeof test>[2]>[1]): Promise<Snapshot> => {
  await openFixture(page, id)
  const world = await snapshot(page)
  // `observe` only dispatches read-only QA, and openFixture dispatches none.
  const changes = await stateChangingQaCommands(page)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
  expect(changes).toBe(0)
  expect(world.mode).toBe('survival')
  expect(world.dimension).toBe('overworld')
  return world
}

test.describe('fixture worlds open without QA', () => {
  test('F01 starts where a new world starts', async ({ page }, testInfo) => {
    const world = await openAndCountQa(page, 'F01', testInfo)
    expect(world.pose.feetPosition.x).toBeCloseTo(0.5, 1)
    expect(world.pose.feetPosition.z).toBeCloseTo(0.5, 1)
    expect(inventoryCounts(world)).toEqual({})
  })

  test('F02 holds the animals, wheat, seeds and shears', async ({ page }, testInfo) => {
    const world = await openAndCountQa(page, 'F02', testInfo)
    expect(inventoryCounts(world)).toEqual({ wheat: 16, wheat_seeds: 16, shears: 1 })
    const kinds = kindCounts(world)
    for (const kind of ['cow', 'pig', 'sheep', 'chicken']) expect(kinds[kind] ?? 0, kind).toBeGreaterThanOrEqual(2)
    await expect.poll(async () => (await snapshot(page)).pose.feetPosition.y).toBe(STAGE_STANDING_Y)
  })

  test('F03 holds coal, logs and raw beef at the furnace', async ({ page }, testInfo) => {
    const world = await openAndCountQa(page, 'F03', testInfo)
    expect(inventoryCounts(world)).toEqual({ coal: 16, oak_log: 16, beef: 8 })
    await expect.poll(async () => (await snapshot(page)).pose.feetPosition.y).toBe(STAGE_STANDING_Y)
  })

  test('F12 holds every mob kind the host can spawn', async ({ page }, testInfo) => {
    const world = await openAndCountQa(page, 'F12', testInfo)
    const kinds = kindCounts(world)
    for (const kind of [
      'zombie', 'skeleton', 'creeper', 'spider', 'enderman', 'zombified_piglin', 'blaze', 'endermite',
      'cow', 'pig', 'sheep', 'chicken',
    ]) expect(kinds[kind] ?? 0, kind).toBeGreaterThanOrEqual(1)
    expect(world.villagers.length).toBe(1)
  })
})
