import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { EntityKind } from '@nerima-games/mc-kernel'
import { expect, type Page } from '@playwright/test'
import { itemStack, emptyFurnaceState, storageFromInventory, INVENTORY_SLOT_COUNT, TotalExperience, HungerPoints, EntityHealthPoints } from '@nerima-games/mc-sim'
import { sealSaveEnvelope, type SaveEnvelope } from '@nerima-games/mc-save'
import { initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import { SESSION_FORMAT_VERSION, sessionHeadKey, type SessionState } from '../../../../apps/web/session-persistence'
import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, walkTo } from '../../../drivers/navigate'
import { clearDatabase } from '../../../helpers/database'
import { autoStartSessions } from '../../../helpers/session'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { waitForWorld } from '../sky-scene'
import {
  advance, baseState, cell, countItem, fill, openPlatform, put, readRecord, snapshot, useOnto, within, writeRecords, Y,
} from './s11-save-scene'

const TICKS_PER_SEC = 20

const grounded = (page: Page): Promise<void> =>
  expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')

const placeStone = async (page: Page, at: BlockAt): Promise<void> => {
  const before = countItem(await snapshot(page), 'stone')
  await useOnto(page, at)
  const after = await within(page, 3, async () => countItem(await snapshot(page), 'stone'), (count) => count < before)
  expect(after, `a stone is placed at ${JSON.stringify(at)}`).toBe(before - 1)
}

type InterruptedWindow = Window & { __catalogInterrupt?: { readonly by: 'reload' | 'close'; readonly atPut: number; puts: number }; __catalogClose?: () => Promise<void> }

/** Leaves the page from inside the `atPut`-th record write after it is armed, while its transaction is still open. */
const installInterrupt = (): void => {
  const original = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function put(this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = original.apply(this, args)
    const win = window as InterruptedWindow
    const interrupt = win.__catalogInterrupt
    if (interrupt !== undefined) {
      interrupt.puts += 1
      if (interrupt.puts === interrupt.atPut) {
        if (interrupt.by === 'reload') location.reload()
        else void win.__catalogClose?.()
      }
    }
    return request
  }
}

test('R-03 leaving the page in the middle of a save keeps the state from before or after it', { tag: ['@catalog:t1/R-03'] }, async ({ page, context }) => {
  const STONES = 32
  await context.addInitScript(installInterrupt)
  let closed = Promise.resolve()
  await context.exposeBinding('__catalogClose', ({ page: source }) => { closed = source.close() })
  await autoStartSessions(context)
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, slots: [{ item: 'stone', count: STONES }] })
  const url = page.url()

  // The far cells first, so that no placed stone hides the next cell.
  const cells = [5, 11, 6, 10, 7, 9].map((x) => cell(x, 6))
  const cases = cells.map((at, index) => ({ at, by: index % 2 === 0 ? 'reload' as const : 'close' as const, atPut: 1 + Math.floor(index / 2) }))
  let current = page
  for (const [index, { at, by, atPut }] of cases.entries()) {
    const what = `${by} at write ${String(atPut)}`
    await placeStone(current, at)
    if (by === 'reload') {
      const left = current.waitForEvent('framenavigated', { timeout: 60_000 })
      await current.evaluate((interrupt) => { (window as InterruptedWindow).__catalogInterrupt = { ...interrupt, puts: 0 } }, { by, atPut })
      await left
    } else {
      const left = current.waitForEvent('close', { timeout: 60_000 })
      await current.evaluate((interrupt) => { (window as InterruptedWindow).__catalogInterrupt = { ...interrupt, puts: 0 } }, { by, atPut })
      await left
      await closed
      current = await context.newPage()
      await current.goto(url)
    }
    await waitForWorld(current)
    await grounded(current)

    const inventory = countItem(await snapshot(current), 'stone')
    const world = await readSave(current)
    // Every stone on the platform counts, so a stone that landed beside its cell is not taken for a lost one.
    const stones = fill(cell(0, 0), cell(15, 15, Y + 3), 'stone').map(({ at: candidate }) => candidate).filter((candidate) => {
      const saved = world.blockAt('overworld', candidate)
      return saved !== 'not-saved' && saved.block === 'stone'
    })
    await test.info().attach(`${what}.json`, { body: JSON.stringify({ inventory, stones }), contentType: 'application/json' })
    const placed = stones.length
    expect(inventory + placed, `${what}: stones held and stones placed`).toBe(STONES)
    // The next case needs the cell filled either way: the save may have kept the state before it.
    await ensurePointerLock(current)
    if (placed <= index) await placeStone(current, at)
  }
})

const stack = (item: string, count: number) => Result.getOrThrow(itemStack(item as never, count))

test('R-04 every kind of state comes back after a reload', { tag: ['@catalog:t1/R-04'] }, async ({ page }) => {
  const chest = cell(3, 3)
  const furnace = cell(5, 3)
  const crop = cell(8, 3)
  const base = baseState()
  const storage = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) =>
      ({ 0: stack('stone', 40), 3: stack('apple', 7), 20: stack('iron_pickaxe', 1) } as Record<number, ReturnType<typeof stack>>)[index]),
  })
  const pick = storage.inventoryDurability[20]!
  const helmet = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => index === 0 ? stack('iron_helmet', 1) : undefined) })
  await openPlatform(page, {
    player: { x: 6.5, z: 7.5 },
    blocks: [
      put(chest, 'chest'), put(furnace, 'furnace'),
      put(cell(8, 3, Y - 1), 'farmland'), put(cell(9, 3, Y - 1), 'water'), put(crop, 'wheat_crop'),
      ...fill(cell(11, 10), cell(15, 10, Y + 1), 'glass'), ...fill(cell(11, 14), cell(15, 14, Y + 1), 'glass'),
      ...fill(cell(11, 11), cell(11, 13, Y + 1), 'glass'), ...fill(cell(15, 11), cell(15, 13, Y + 1), 'glass'),
    ],
    state: {
      storage: {
        ...storage,
        inventoryDurability: storage.inventoryDurability.map((durability, index) => index === 20 ? { ...pick, current: pick.max - 11 } : durability),
        equipment: { slots: { ...storage.equipment.slots, head: { ...stack('iron_helmet', 1), durability: { ...helmet.inventoryDurability[0]!, current: 50 } } } },
      },
      vitals: { ...base.vitals, totalExperience: TotalExperience(137), hungerPoints: HungerPoints(13), healthPoints: EntityHealthPoints(15) },
      time: { ...base.time, ticks: 3000 },
      containerStorage: {
        version: 3,
        containers: [{
          id: `overworld:${String(chest.x)},${String(chest.y)},${String(chest.z)}`,
          kind: 'chest',
          slots: Array.from({ length: 27 }, (_, index) => index === 4 ? { ...stack('diamond', 5), durability: null } : null),
        }],
      },
      furnaces: [{ dimension: 'overworld', position: furnace, state: { ...Result.getOrThrow(emptyFurnaceState()), input: stack('raw_iron', 8), fuel: stack('coal', 4) } }],
      crops: { crops: [{ dimension: 'overworld', position: crop, crop: 'wheat_crop', growthSecs: 40 }] } as unknown as SessionState['crops'],
      entities: {
        ...base.entities,
        overworld: { entities: [{ id: 'e:0', kind: 'cow', feetPosition: { x: 13.5, y: Y, z: 12.5 }, healthPoints: 6, behaviour: initialBehaviourOfKind(EntityKind('cow')) }], nextSerial: 1 },
      },
    },
  })
  // Play a little, so that what comes back is not just what the test wrote.
  await placeStone(page, cell(6, 5))
  expect(await walkTo(page, { x: 2.5, y: Y, z: 9.5 }, { timeoutMs: 120_000 }), 'the player walked').toBe(true)
  // One ingot takes 10 s.
  await advance(page, 12)

  const saved = (await readSave(page)).state
  const before = await snapshot(page)
  await page.reload()
  await waitForWorld(page)
  await grounded(page)
  const after = await snapshot(page)
  const reopened = await readSave(page)
  const restored = reopened.state

  for (const axis of ['x', 'y', 'z'] as const) {
    expect.soft(Math.abs(after.pose.feetPosition[axis] - before.pose.feetPosition[axis]), `position ${axis}`).toBeLessThan(0.1)
  }
  expect.soft(after.inventory.slots, 'inventory').toEqual(before.inventory.slots)
  expect.soft(after.inventory.durability, 'durability').toEqual(before.inventory.durability)
  expect.soft(after.inventory.slots[0], 'the stone placed before the reload stays placed').toMatchObject({ item: 'stone', count: 39 })
  expect.soft(reopened.blockAt('overworld', cell(6, 5)), 'the placed stone').toMatchObject({ block: 'stone' })
  expect.soft(after.vitals.totalExperience, 'experience').toBe(137)
  expect.soft(after.inventory.equipment, 'equipment').toEqual(before.inventory.equipment)
  expect.soft(after.inventory.equipment, 'equipment').toMatchObject({ head: { item: 'iron_helmet', durability: { current: 50 } } })
  expect.soft(after.vitals.hungerPoints, 'hunger').toBeLessThanOrEqual(before.vitals.hungerPoints)
  expect.soft(after.vitals.hungerPoints, 'hunger').toBeGreaterThanOrEqual(before.vitals.hungerPoints - 1)
  expect.soft(saved.time.ticks, 'the clock ran before the reload').toBeGreaterThan(3000 + 10 * TICKS_PER_SEC)
  // The clock runs on while the test reads: no earlier than before, and at most two minutes later.
  expect.soft(restored.time.ticks, 'time of day').toBeGreaterThanOrEqual(saved.time.ticks)
  expect.soft(restored.time.ticks, 'time of day').toBeLessThan(saved.time.ticks + 120 * TICKS_PER_SEC)
  expect.soft(after.containerStorage, 'chest').toEqual(before.containerStorage)
  expect.soft(JSON.stringify(after.containerStorage), 'chest').toContain('diamond')

  const furnaceOf = (state: SessionState) => state.furnaces.find(({ position }) => position.x === furnace.x && position.z === furnace.z)?.state
  const [smeltedBefore, smeltedAfter] = [saved, restored].map((state) => furnaceOf(state)?.output?.count ?? 0)
  expect.soft(smeltedBefore, 'the furnace worked before the reload').toBeGreaterThanOrEqual(1)
  expect.soft(smeltedAfter, 'furnace output').toBeGreaterThanOrEqual(smeltedBefore!)
  expect.soft((furnaceOf(restored)?.input?.count ?? 0) + smeltedAfter!, 'iron in the furnace').toBe(8)

  const growth = (state: SessionState): number => state.crops.crops.find(({ position }) => position.x === crop.x && position.z === crop.z)?.growthSecs ?? -1
  expect.soft(growth(saved), 'the crop grew before the reload').toBeGreaterThan(40)
  expect.soft(growth(restored), 'crop growth').toBeGreaterThanOrEqual(growth(saved))
  expect.soft(growth(restored), 'crop growth').toBeLessThan(growth(saved) + 120)

  const cow = after.entities.find(({ id }) => id === 'e:0')
  expect.soft(cow, 'the cow').toMatchObject({ kind: 'cow', healthPoints: 6 })
  expect.soft(cow?.feetPosition.x ?? 0, 'the cow is still in its pen').toBeGreaterThan(11)
})

test('R-05 edits in two dimensions are both kept', { tag: ['@catalog:t1/R-05'] }, async ({ page }) => {
  const portalZ = 4
  const overworldEdit = cell(9, 6)
  // Below the bedrock roof, and near enough to the overworld portal for the game to link the two.
  const NETHER_Y = 100
  await openPlatform(page, {
    player: { x: 6.5, z: 8.5 },
    slots: [{ item: 'stone', count: 8 }],
    blocks: [
      ...fill(cell(4, portalZ, Y - 1), cell(7, portalZ, Y + 3), 'obsidian'),
      ...fill(cell(5, portalZ), cell(6, portalZ, Y + 2), 'nether_portal'),
      ...fill(cell(0, 0, NETHER_Y - 1), cell(15, 15, NETHER_Y - 1), 'netherrack', 'nether'),
      ...fill(cell(0, 0, NETHER_Y), cell(15, 15, NETHER_Y + 4), 'air', 'nether'),
      ...fill(cell(4, portalZ, NETHER_Y - 1), cell(7, portalZ, NETHER_Y + 3), 'obsidian', 'nether'),
      ...fill(cell(5, portalZ, NETHER_Y), cell(6, portalZ, NETHER_Y + 2), 'nether_portal', 'nether'),
    ],
    state: {
      portals: [
        { dimension: 'overworld', position: cell(5, portalZ) },
        { dimension: 'nether', position: cell(6, portalZ, NETHER_Y) },
      ],
    },
  })
  await placeStone(page, overworldEdit)
  await walkTo(page, { x: 6, y: Y, z: portalZ + 0.5 }, { within: 0.3, timeoutMs: 120_000 })
  await expect.poll(async () => (await snapshot(page)).dimension, { message: 'the portal leads to the nether', timeout: 300_000 }).toBe('nether')
  await waitForWorld(page)
  await grounded(page)
  await ensurePointerLock(page)

  // Out of the portal first, or it would carry the player back.
  expect(await walkTo(page, { x: 8.5, y: NETHER_Y, z: 7.5 }, { timeoutMs: 120_000 }), 'walked out of the portal').toBe(true)
  const netherEdit = cell(8, 5, NETHER_Y)
  await placeStone(page, netherEdit)

  await readSave(page)
  await page.reload()
  await waitForWorld(page)
  await grounded(page)
  expect((await snapshot(page)).dimension, 'the player is still in the nether').toBe('nether')
  const world = await readSave(page)
  expect.soft(world.blockAt('nether', netherEdit), 'the nether edit').toMatchObject({ block: 'stone' })
  expect.soft(world.blockAt('overworld', overworldEdit), 'the overworld edit').toMatchObject({ block: 'stone' })
  expect.soft(countItem(await snapshot(page), 'stone')).toBe(6)
})

const fixtureText = (name: string): Buffer => readFileSync(new URL(`../../../../test/fixtures/${name}`, import.meta.url))
const v17Envelope = (name: string): SaveEnvelope => JSON.parse(fixtureText(name).toString('utf8')) as SaveEnvelope

/** Puts old records where the host will look for them, before any game runs. */
const store = async (page: Page, records: ReadonlyArray<{ readonly key: string; readonly envelope: unknown }>): Promise<void> => {
  await clearDatabase(page)
  await writeRecords(page, records)
}

const V17_SESSION = 'v17-fixture'

test('R-07 a version 17 save opens with its contents', { tag: ['@catalog:t1/R-07'] }, async ({ page }) => {
  await store(page, [{ key: sessionHeadKey(V17_SESSION), envelope: v17Envelope('session-v17-envelope.json') }])
  await autoStartSessions(page)
  await page.goto(`/?session=${V17_SESSION}`)
  await waitForWorld(page)
  const live = await snapshot(page)
  expect.soft(live.inventory.slots[0], 'stone').toMatchObject({ item: 'stone', count: 12 })
  expect.soft(live.inventory.slots[1], 'flint and steel').toMatchObject({ item: 'flint_and_steel', count: 1 })
  expect.soft(live.inventory.durability[1], 'its wear').toEqual({ current: 64, max: 64 })
  expect.soft(live.vitals.totalExperience, 'experience').toBe(37)
  const world = await readSave(page, V17_SESSION)
  expect.soft(world.state.seed, 'seed').toBe(42)
  expect.soft(world.state.time.ticks, 'time of day').toBeGreaterThanOrEqual(12345)
  expect.soft(world.state.containerStorage.containers.find(({ id }) => id === 'overworld:4,65,-2')?.slots[0], 'chest').toMatchObject({ item: 'stone', count: 12 })
  expect((await readRecord(page, sessionHeadKey(V17_SESSION)) as SaveEnvelope).version, 'saved again in the current format').toBe(SESSION_FORMAT_VERSION)
})

test('R-07 a version 17 brewing stand keeps its bottles', { tag: ['@catalog:t1/R-07'] }, async ({ page }) => {
  const session = 'v17-brewing-fuel-5'
  await store(page, [{ key: sessionHeadKey(session), envelope: v17Envelope('session-v17-brewing-fuel-5-envelope.json') }])
  await autoStartSessions(page)
  await page.goto(`/?session=${session}`)
  await waitForWorld(page)
  const { brewing } = (await readSave(page, session)).state
  // The brew may already have started or finished; the bottle is there either way.
  expect(brewing.bottles.filter((bottle) => bottle !== undefined)).toHaveLength(1)
})

test('R-07 a version 20 world opens with its contents', { tag: ['@catalog:t1/R-07'] }, async ({ page }) => {
  const session = 'save-v20'
  const records = JSON.parse(gunzipSync(fixtureText('save-v20-session.json.gz')).toString('utf8')) as ReadonlyArray<readonly [string, SaveEnvelope]>
  await store(page, records.map(([key, envelope]) => ({ key, envelope })))
  await autoStartSessions(page)
  await page.goto(`/?session=${session}`)
  await waitForWorld(page)
  expect((await snapshot(page)).inventory.slots[0]).toMatchObject({ item: 'diamond_pickaxe', count: 1 })
  expect((await readSave(page, session)).state.workstations?.customNames).toEqual({ '0': 'Silk Runner' })
})

test('R-07 a version 16 save is refused with a reason and left as it was', { tag: ['@catalog:t1/R-07'] }, async ({ page }) => {
  const key = sessionHeadKey(V17_SESSION)
  const { format, payload } = v17Envelope('session-v17-envelope.json')
  const old = Result.getOrThrow(sealSaveEnvelope({ format, version: 16 as SaveEnvelope['version'], payload }))
  await store(page, [{ key, envelope: old }])
  await autoStartSessions(page)
  await page.goto(`/?session=${V17_SESSION}`)
  await expect(page.getByTestId('title-screen')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByText('This world was saved by an older version that can no longer be opened.')).toBeVisible()
  expect(await readRecord(page, key), 'the old record is untouched').toEqual(JSON.parse(JSON.stringify(old)))
})
