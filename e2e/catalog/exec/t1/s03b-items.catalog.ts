import { expect, type Page } from '@playwright/test'
import type { BlockType, ItemType } from '@nerima-games/mc-kernel'
import { INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const NOON = 12_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Drop = { readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly item?: string; readonly count?: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<Drop>
}
type Sample = { readonly secs: number; readonly drops: ReadonlyArray<Drop> }

test.use({ viewport: { width: 640, height: 360 } })

const FLOOR: ReadonlyArray<Placed> = Array.from({ length: 225 }, (_, index) =>
  [1 + (index % 15), GROUND - 1, 1 + Math.floor(index / 15), 'stone'] as const)
const CENTRE: Vec = { x: 8.5, y: GROUND, z: 8.5 }

type Stage = {
  readonly blocks?: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly drops?: ReadonlyArray<{ readonly item: ItemType; readonly count: number; readonly at: Vec }>
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const open = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, 'F01', {
    slots: stage.slots ?? [],
    blocks: [...FLOOR, ...stage.blocks ?? []].map(([x, y, z, block]) => ({ dimension: 'overworld', at: { x, y, z }, block })),
    state: {
      player: { feetPosition: stage.from ?? CENTRE, yawRadians: 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: NOON },
      entities: {
        overworld: {
          entities: (stage.drops ?? []).map(({ item, count, at }, index) => ({
            id: `drop-${String(index)}`, kind: 'dropped_item', feetPosition: at, healthPoints: 1,
            behaviour: { _tag: 'DroppedItem', item, count, durability: null, enchantments: [], elapsedSecs: 0 },
          })),
          nextSerial: 100,
        },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
}

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits on the simulation's own clock, so a slow renderer never changes what a test measures. */
const advance = async (page: Page, secs: number): Promise<Snapshot> => {
  const target = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => value.environmentalContact.simulationElapsedSecs >= target, `${String(secs)} simulated seconds`)
}

const dropsIn = (value: Snapshot): ReadonlyArray<Drop> => value.entities.filter(({ kind }) => kind === 'dropped_item')

/** The drops after every rendered frame for `secs` simulated seconds. Only reads the game. */
const record = (page: Page, secs: number): Promise<ReadonlyArray<Sample>> =>
  page.evaluate(async (span) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const samples: Sample[] = []
    for (;;) {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const value = result.value as Snapshot
      const secsNow = value.environmentalContact.simulationElapsedSecs
      if (samples.at(-1)?.secs !== secsNow) {
        samples.push({ secs: secsNow, drops: value.entities.filter(({ kind }) => kind === 'dropped_item') })
      }
      if (secsNow >= samples[0]!.secs + span) return samples
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, secs)

const countOf = (value: Snapshot, item: string): number =>
  value.inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** Falls faster and faster, then lies still on the floor. */
const expectFallAndRest = (samples: ReadonlyArray<Sample>, what: string): void => {
  const path = samples.filter(({ drops }) => drops.length > 0).map(({ secs, drops }) => ({ secs, y: drops[0]!.feetPosition.y }))
  expect(path.length, `${what} is an item in the world`).toBeGreaterThan(3)
  const top = path.reduce((best, here) => (here.y >= best.y ? here : best))
  const landed = path.find(({ secs, y }) => secs > top.secs && y < GROUND + 0.3)
  expect(top.y, `${what} starts in the air`).toBeGreaterThan(GROUND + 0.3)
  expect(landed, `${what} reaches the floor`).toBeDefined()
  // The step onto the floor is left out: the floor cuts it short.
  const fall = path.filter(({ secs }) => secs >= top.secs && secs < landed!.secs)
  expect(fall.filter(({ y }) => y < top.y).length, `${what} is seen between its highest point and the floor`).toBeGreaterThanOrEqual(2)
  const speeds = fall.slice(1).map(({ secs, y }, index) => (fall[index]!.y - y) / (secs - fall[index]!.secs))
  for (const [index, speed] of speeds.slice(1).entries()) {
    expect(speed, `${what} falls faster and faster: ${speeds.map((value) => value.toFixed(2)).join(', ')} b/s`).toBeGreaterThan(speeds[index]!)
  }
  const rest = path.filter(({ secs }) => secs >= path.at(-1)!.secs - 1)
  expect(Math.max(...rest.map(({ y }) => y)) - Math.min(...rest.map(({ y }) => y)), `${what} lies still`).toBeLessThan(0.01)
  expect(Math.abs(rest.at(-1)!.y - GROUND), `${what} lies on the floor`).toBeLessThan(0.3)
}

test('F-04 a thrown item falls and lies on the floor', { tag: ['@catalog:t1/F-04', '@catalog:t2/G-02'] }, async ({ page }) => {
  await open(page, { slots: [{ item: 'cobblestone', count: 1 }] })
  await ensurePointerLock(page)
  const recording = record(page, 4)
  await page.keyboard.press('KeyQ')
  const samples = await recording
  expect(samples.at(-1)!.drops.map(({ item, count }) => [item, count]), 'the item is in the world').toEqual([['cobblestone', 1]])
  expectFallAndRest(samples, 'the thrown item')
})

test('F-04 what a broken block gives falls and lies on the floor', { tag: ['@catalog:t1/F-04'] }, async ({ page }) => {
  // Four blocks ahead and two up: out of the pick-up range from where it breaks to where it lands.
  await open(page, { blocks: [[8, GROUND + 2, 4, 'dirt']], pitch: Math.atan2(0.88, 4) })
  await ensurePointerLock(page)
  const recording = record(page, 6)
  await page.mouse.down()
  const samples = await recording
  await page.mouse.up()
  await expect(page.locator('#game-canvas'), 'the block breaks').toHaveAttribute('data-breaks-completed', /[1-9]/u)
  expect(countOf(await snapshot(page), 'dirt'), 'nothing is picked up from four blocks away').toBe(0)
  expectFallAndRest(samples, 'the item of the block')
})

test('F-04 equal items side by side become one stack, and others do not', { tag: ['@catalog:t1/F-04'] }, async ({ page }) => {
  await open(page, { slots: [{ item: 'cobblestone', count: 2 }, { item: 'dirt', count: 1 }] })
  await ensurePointerLock(page)
  // The player stands still, so all three come to lie in the same place.
  for (const [thrown, key] of ['KeyQ', 'KeyQ', 'Digit2', 'KeyQ'].entries()) {
    await page.keyboard.press(key)
    await advance(page, 0.5)
    const now = await snapshot(page)
    if (key === 'KeyQ') expect(dropsIn(now).length, `after key ${String(thrown + 1)}`).toBeGreaterThan(0)
    // One key press throws one item: two that left the hand as a stack would never have to merge.
    if (thrown === 0) {
      expect(countOf(now, 'cobblestone'), 'cobblestone still in the hand after the first throw').toBe(1)
      expect(dropsIn(now).map(({ item, count }) => [item, count]), 'the first throw').toEqual([['cobblestone', 1]])
    }
  }
  const after = await advance(page, 3)
  expect(countOf(after, 'cobblestone') + countOf(after, 'dirt'), 'everything is thrown').toBe(0)
  expect(dropsIn(after).map(({ item, count }) => `${String(count)} ${String(item)}`).sort(), 'what lies in the world').toEqual(['1 dirt', '2 cobblestone'])
})

test('F-04 an item is picked up from inside a block and a half and not from outside', { tag: ['@catalog:t1/F-04', '@catalog:t2/G-02'] }, async ({ page }) => {
  for (const [distance, taken] of [[1.7, false], [1.3, true]] as const) {
    await open(page, { drops: [{ item: 'cobblestone', count: 1, at: { ...CENTRE, z: CENTRE.z - distance } }] })
    const after = await advance(page, 4)
    expect(countOf(after, 'cobblestone'), `an item ${String(distance)} blocks away`).toBe(taken ? 1 : 0)
    expect(dropsIn(after).length, 'what is still in the world').toBe(taken ? 0 : 1)
  }
})

test('F-04 an item disappears after five minutes', { tag: ['@catalog:t1/F-04'] }, async ({ page }) => {
  await open(page, { drops: [{ item: 'cobblestone', count: 1, at: { x: 3.5, y: GROUND, z: 3.5 } }] })
  expect(dropsIn(await advance(page, 285)).length, 'after 285 seconds').toBe(1)
  expect(dropsIn(await advance(page, 25)).length, 'after 310 seconds').toBe(0)
})

test('F-05 with every slot full an item stays on the ground', { tag: ['@catalog:t1/F-05', '@catalog:t2/G-02'] }, async ({ page }) => {
  const full = Array.from({ length: INVENTORY_SLOT_COUNT }, (): SlotSpec => ({ item: 'cobblestone', count: 64 }))
  const drops = [{ item: 'dirt', count: 3, at: { ...CENTRE, z: 5.5 } }] as const
  /** Walks over the item and stands on it. */
  const collect = async (slots: ReadonlyArray<SlotSpec>): Promise<Snapshot> => {
    await open(page, { slots, drops })
    await ensurePointerLock(page)
    await page.keyboard.down('KeyW')
    await until(page, ({ pose }) => pose.feetPosition.z < 5.7, 'the player reaches the item')
    await page.keyboard.up('KeyW')
    return advance(page, 3)
  }
  expect(full, 'the inventory has 36 slots').toHaveLength(36)
  const refused = await collect(full)
  expect(dropsIn(refused).map(({ item, count }) => [item, count]), 'the item still lies there').toEqual([['dirt', 3]])
  expect(countOf(refused, 'dirt'), 'none of it is in the inventory').toBe(0)
  expect(countOf(refused, 'cobblestone'), 'nothing was pushed out').toBe(36 * 64)

  const taken = await collect(full.slice(1))
  expect([dropsIn(taken).length, countOf(taken, 'dirt')], 'one free slot takes it').toEqual([0, 3])
})
