import { expect, type Page } from '@playwright/test'
import type { BlockStateValues, BlockType } from '@nerima-games/mc-kernel'
import { HungerPoints, type TimeState } from '@nerima-games/mc-sim'
import { PNG } from 'pngjs'

import type { SessionState } from '../../../../apps/web/session-persistence'
import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { autopilotObservation } from '../../../drivers/exec/observation'
import { lookAt } from '../../../drivers/input'
import { feet, lookAtPoint, walkTo } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { waitForWorld } from '../sky-scene'
import {
  advance, baseState, cell, click, countItem, elapsed, expectApprovedImage, fill, openPlatform, put, snapshot, useOnto, within, Y,
} from './s08-environment-scene'

/** The middle of the view, clear of the HUD, the held item and the crosshair's row of messages. */
const VIEW = { x: 340, y: 120, width: 600, height: 200 }
/** Puts the top of the sky, where the sun stands at noon and the moon at midnight, in the middle of the view. */
const HIGH_SKY = Math.PI / 2 - Math.atan(140 / (360 / Math.tan((35 * Math.PI) / 180)))

const view = (page: Page): Promise<Buffer> => page.screenshot({ clip: VIEW })

/** Mean brightness of the view, from 0 to 255. */
const brightness = (image: Buffer): number => {
  const { data } = PNG.sync.read(image)
  let total = 0
  for (let index = 0; index < data.length; index += 4) total += data[index]! * 0.2126 + data[index + 1]! * 0.7152 + data[index + 2]! * 0.0722
  return total / (data.length / 4)
}

/** The share of pixels more than a few levels apart between two views of the same size. */
const changed = (left: Buffer, right: Buffer): number => {
  const [a, b] = [PNG.sync.read(left).data, PNG.sync.read(right).data]
  let count = 0
  for (let index = 0; index < a.length; index += 4) {
    if ([0, 1, 2].some((channel) => Math.abs(a[index + channel]! - b[index + channel]!) > 8)) count += 1
  }
  return count / (a.length / 4)
}

const DAY_TICKS = 24_000

const openAt = async (page: Page, ticks: number): Promise<void> => {
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, state: { time: { ...baseState().time, ticks } } })
  await lookAt(page, 0, HIGH_SKY)
  await advance(page, 0.5)
}

test('L-01 a day lasts 20 minutes and the sky follows it', { tag: ['@catalog:t1/L-01'] }, async ({ page }) => {
  await openAt(page, DAY_TICKS / 2)
  const clock = async (): Promise<{ time: TimeState; secs: number }> => ({ time: (await autopilotObservation(page)).time as TimeState, secs: await elapsed(page) })
  const from = await clock()
  await advance(page, 30)
  const to = await clock()
  const perSec = (to.time.ticks - from.time.ticks) / (to.secs - from.secs)
  // The two readings of one moment are up to a frame, half a second, apart.
  expect(Math.abs(perSec - 20), `ticks in a simulated second: ${String(perSec)}`).toBeLessThan(1)
  expect(to.time.dayLengthTicks, 'ticks in a day').toBe(DAY_TICKS)

  // The clock starts at midnight: a quarter is dawn, a half noon, three quarters dusk.
  const skies: Record<string, Buffer> = {}
  for (const [name, ticks] of [
    ['midnight', 0], ['dawn', DAY_TICKS / 4], ['noon', DAY_TICKS / 2], ['dusk', DAY_TICKS * 3 / 4], ['next-noon', DAY_TICKS * 3 / 2],
  ] as const) {
    await openAt(page, ticks)
    skies[name] = await view(page)
    await test.info().attach(`sky-${name}.png`, { body: skies[name], contentType: 'image/png' })
  }
  const light = Object.fromEntries(Object.entries(skies).map(([name, image]) => [name, brightness(image)]))
  await test.info().attach('sky-brightness.json', { body: JSON.stringify(light), contentType: 'application/json' })
  expect(light['noon'], 'noon against dawn').toBeGreaterThan(light['dawn']! + 10)
  expect(light['noon'], 'noon against dusk').toBeGreaterThan(light['dusk']! + 10)
  expect(light['dawn'], 'dawn against midnight').toBeGreaterThan(light['midnight']!)
  expect(light['dusk'], 'dusk against midnight').toBeGreaterThan(light['midnight']!)
  expect(Math.abs(light['next-noon']! - light['noon']!), 'noon against the next noon').toBeLessThan(5)
  for (const name of ['midnight', 'dawn', 'noon', 'dusk']) await expectApprovedImage(`L-01-${name}`, skies[name]!)
})

test('L-01 the moon goes through eight phases in eight nights', { tag: ['@catalog:t1/L-01'] }, async ({ page }) => {
  const moons: Buffer[] = []
  for (let night = 0; night < 8; night += 1) {
    await openAt(page, night * DAY_TICKS)
    moons.push(await view(page))
  }
  const light = moons.map(brightness)
  await test.info().attach('moon-brightness.json', { body: JSON.stringify(light), contentType: 'application/json' })
  const [full, dark] = [light[0]!, light[4]!]
  expect(full, 'the full moon of the first night against the new moon four nights later').toBeGreaterThan(dark + 0.5)
  for (let night = 1; night < 8; night += 1) {
    expect(changed(moons[night]!, moons[night - 1]!), `the moon of night ${String(night)} differs from the night before`).toBeGreaterThan(0.0005)
  }
  for (const [night, moon] of moons.entries()) await expectApprovedImage(`L-01-moon-${String(night)}`, moon)
})

const weatherOf = (weather: SessionState['weather']['weather']): Partial<SessionState> => ({ weather: { ...baseState().weather, weather, remainingSecs: 600 } as SessionState['weather'] })

// Rain and snow move all the time, so no baseline can match them. What falls is what moves between two views of
// one weather: the colour the weather gives the sky is the same in both.
for (const { falls, x } of [{ falls: 'rain', x: 8.5 }, { falls: 'snow', x: 104.5 }] as const) {
  test(`L-03 ${falls} is drawn where the biome calls for it`, { tag: ['@catalog:t1/L-03'] }, async ({ page }) => {
    const chunk = Math.floor(x / 16) * 16
    const open = async (weather: 'clear' | 'rain'): Promise<readonly [Buffer, Buffer]> => {
      await openPlatform(page, {
        player: { x, z: 8.5 },
        blocks: chunk === 0 ? [] : fill(cell(chunk, 0, Y - 1), cell(chunk + 15, 15, Y - 1), 'stone'),
        state: weatherOf(weather),
      })
      await lookAt(page, 0, 0.3)
      await advance(page, 1)
      const first = await view(page)
      await advance(page, 0.5)
      return [first, await view(page)]
    }
    const canvas = page.locator('#game-canvas')
    const clear = await open('clear')
    await expect(canvas).toHaveAttribute('data-weather-precipitation', 'none')
    const falling = await open('rain')
    for (const [index, image] of falling.entries()) await test.info().attach(`${falls}-${String(index)}.png`, { body: image, contentType: 'image/png' })
    const moved = { clear: changed(...clear), falling: changed(...falling) }
    await test.info().attach(`${falls}-moved.json`, { body: JSON.stringify(moved), contentType: 'application/json' })
    await expect(canvas).toHaveAttribute('data-weather-precipitation', falls)
    await expect(canvas).toHaveAttribute('data-weather-particles', /^[1-9]\d*$/u)
    expect(moved.falling, `share of the view that moves in ${falls}, against ${String(moved.clear)} in clear weather`).toBeGreaterThan(moved.clear + 0.005)
  })
}

type FlashWindow = Window & { __catalogFlash?: Promise<{ readonly flash: string; readonly after: string }> }

/** A WebGL canvas is empty once its frame has been shown; this one keeps the frame, so that it can be read at any time. */
const keepDrawing = (): void => {
  const original = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, options?: object) => RenderingContext | null
  HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, type: string, options?: object) {
    return original.call(this, type, type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options)
  } as typeof HTMLCanvasElement.prototype.getContext
}

/**
 * Keeps what the game canvas shows during the next flash and just after it. A flash lasts four frames, too short
 * for a screenshot. The host writes `data-weather-lightning` once a frame; the second write of a flash comes when
 * the canvas holds the flash whether the frame is drawn before the write or after it.
 */
const watchFlash = (page: Page): Promise<void> => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
  ;(window as FlashWindow).__catalogFlash = new Promise((resolve) => {
    let [lit, dark, flash] = [0, 0, '']
    const observer = new MutationObserver(() => {
      if (canvas.getAttribute('data-weather-lightning') === 'true') {
        lit += 1
        if (lit === 2) flash = canvas.toDataURL('image/png')
      } else if (flash !== '') {
        dark += 1
        if (dark < 3) return
        observer.disconnect()
        resolve({ flash, after: canvas.toDataURL('image/png') })
      }
    })
    observer.observe(canvas, { attributeFilter: ['data-weather-lightning'] })
  })
})

test('L-03 lightning flashes and takes health from a player under the open sky', { tag: ['@catalog:t1/L-03'] }, async ({ page }) => {
  await page.addInitScript(keepDrawing)
  // Too hungry to heal, so a reading taken a moment after the strike still shows all it took.
  await openPlatform(page, {
    player: { x: 8.5, z: 8.5 },
    state: { ...weatherOf('thunder'), vitals: { ...baseState().vitals, hungerPoints: HungerPoints(10) } },
  })
  await lookAt(page, 0, 0.3)
  const before = (await snapshot(page)).vitals.healthPoints
  await watchFlash(page)
  // Several strikes are due in this time.
  const after = await within(page, 90, async () => (await snapshot(page)).vitals.healthPoints, (health) => health < before)
  // What one strike takes on Normal; no mob's blow takes as much.
  expect(before - after, 'health the strike took').toBe(5)
  await advance(page, 5)
  const seen = await page.evaluate(() => Promise.race([(window as FlashWindow).__catalogFlash!, Promise.resolve(undefined)]))
  expect(seen, 'a flash came and went').toBeDefined()
  const [flash, dark] = [seen!.flash, seen!.after].map((url) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
  await test.info().attach('lightning-flash.png', { body: flash!, contentType: 'image/png' })
  await test.info().attach('lightning-after.png', { body: dark!, contentType: 'image/png' })
  const light = { flash: brightness(flash!), after: brightness(dark!) }
  await test.info().attach('lightning-brightness.json', { body: JSON.stringify(light), contentType: 'application/json' })
  expect(light.after, 'the view after the flash was read').toBeGreaterThan(0)
  expect(light.flash, `the view in the flash, against ${String(light.after)} after it`).toBeGreaterThan(light.after + 20)
})

type Liquid = 'water' | 'lava'
const flowOf = async (page: Page, liquid: Liquid, source: BlockAt): Promise<number[]> => {
  const world = await readSave(page)
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
    let reach = 0
    for (let step = 1; step <= 10; step += 1) {
      const saved = world.blockAt('overworld', { ...source, x: source.x + dx! * step, z: source.z + dz! * step })
      if (saved === 'not-saved' || saved.block !== liquid) break
      reach = step
    }
    return reach
  })
}

for (const { liquid, reach, secs } of [{ liquid: 'water', reach: 7, secs: 15 }, { liquid: 'lava', reach: 3, secs: 30 }] as const) {
  test(`L-05 ${liquid} flows ${String(reach)} blocks from its source`, { tag: ['@catalog:t1/L-05'] }, async ({ page }) => {
    const source = cell(8, 7)
    await openPlatform(page, {
      player: { x: 11.5, z: 10.5 },
      blocks: fill(cell(0, 0, Y - 2), cell(15, 15, Y - 2), 'stone'),
      slots: [{ item: `${liquid}_bucket`, count: 1 }],
    })
    await useOnto(page, source)
    await expect(page.locator('body')).toHaveAttribute('data-bucket-result', /./u)
    await advance(page, secs)
    expect((await flowOf(page, liquid, source)), 'blocks reached to the east, west, south and north').toEqual([reach, reach, reach, reach])
    expect((await readSave(page)).blockAt('overworld', source)).toEqual({ block: liquid, state: { level: 0 } })
  })
}

test('L-05 water turns a lava source into obsidian', { tag: ['@catalog:t1/L-05', '@catalog:t3/X-14'] }, async ({ page }) => {
  const lava = cell(8, 6, Y - 1)
  await openPlatform(page, {
    player: { x: 8.5, z: 10.5 },
    blocks: [...fill(cell(0, 0, Y - 2), cell(15, 15, Y - 2), 'stone'), put(lava, 'lava')],
    slots: [{ item: 'water_bucket', count: 1 }],
  })
  expect((await readSave(page)).blockAt('overworld', lava), 'before the water').toMatchObject({ block: 'lava' })
  await useOnto(page, cell(8, 7))
  await advance(page, 10)
  expect((await readSave(page)).blockAt('overworld', lava), 'the lava source becomes obsidian').toMatchObject({ block: 'obsidian' })
})

test('L-05 water turns flowing lava into cobblestone', { tag: ['@catalog:t1/L-05', '@catalog:t3/X-14'] }, async ({ page }) => {
  // A trench one block wide: the lava stops at its third block, one short of where the water arrives.
  const row = 8
  await openPlatform(page, {
    player: { x: 7.5, y: Y + 1, z: row + 1.5 },
    blocks: [...fill(cell(3, row - 1), cell(13, row + 1), 'stone'), ...fill(cell(4, row), cell(12, row), 'air')],
    slots: [{ item: 'lava_bucket', count: 1 }, { item: 'water_bucket', count: 1 }],
  })
  await useOnto(page, cell(4, row))
  await advance(page, 30)
  const lavaEnd = cell(7, row)
  expect((await readSave(page)).blockAt('overworld', lavaEnd), 'the lava has arrived').toMatchObject({ block: 'lava' })
  await page.keyboard.press('Digit2')
  await useOnto(page, cell(10, row))
  await advance(page, 10)
  const world = await readSave(page)
  expect(world.blockAt('overworld', lavaEnd), 'where the water met the flow').toMatchObject({ block: 'cobblestone' })
  expect(world.blockAt('overworld', cell(4, row)), 'the source is untouched').toMatchObject({ block: 'lava' })
})

type Crop = SessionState['crops']['crops'][number]
const cropAt = (at: BlockAt, crop: Crop['crop'], growthSecs = 0): Crop => ({ dimension: 'overworld', position: at, crop, growthSecs }) as Crop
const growth = async (page: Page): Promise<ReadonlyArray<Crop>> => (await snapshot(page)).farming.crops

const usedOne = async (page: Page, item: string, before: number): Promise<void> => {
  expect(await within(page, 2, async () => countItem(await snapshot(page), item), (count) => count === before - 1), `${item} left`).toBe(before - 1)
}

for (const { crop, seed } of [{ crop: 'wheat_crop', seed: 'wheat_seeds' }, { crop: 'potato_crop', seed: 'potato' }] as const) {
  test(`M-02 bone meal advances ${crop} and is used up`, { tag: ['@catalog:t1/M-02'] }, async ({ page }) => {
    const plant = cell(8, 6)
    await openPlatform(page, {
      player: { x: 8.5, z: 8.5 },
      blocks: [put(cell(8, 6, Y - 1), 'farmland'), put(plant, crop)],
      state: { crops: { crops: [cropAt(plant, crop)] } },
      slots: [{ item: 'bone_meal', count: 8 }, { item: seed, count: 1 }],
    })
    const [before, at] = [(await growth(page))[0]!.growthSecs, await elapsed(page)]
    await click(page, { x: plant.x + 0.5, y: plant.y + 0.5, z: plant.z + 0.5 })
    await usedOne(page, 'bone_meal', 8)
    const grown = (await growth(page))[0]!.growthSecs - before
    expect(grown, 'growth beyond the time that passed').toBeGreaterThan(await elapsed(page) - at + 5)
  })
}

test('M-02 bone meal grows a sapling into a tree', { tag: ['@catalog:t1/M-02'] }, async ({ page }) => {
  const plant = cell(8, 5)
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, floor: 'grass_block', blocks: [put(plant, 'sapling')], slots: [{ item: 'bone_meal', count: 64 }] })
  // Each use has a chance to do nothing but spend the meal, so several are given.
  for (let use = 0; use < 20; use += 1) await click(page, { x: plant.x + 0.5, y: plant.y + 0.5, z: plant.z + 0.5 })
  await advance(page, 1)
  expect(countItem(await snapshot(page), 'bone_meal'), 'bone meal left').toBeLessThan(64)
  const world = await readSave(page)
  expect(world.blockAt('overworld', plant), 'where the sapling stood').toMatchObject({ block: 'oak_log' })
  expect(world.blockAt('overworld', { ...plant, y: Y + 2 }), 'two blocks up').toMatchObject({ block: 'oak_log' })
})

test('M-02 bone meal on grass brings up plants', { tag: ['@catalog:t1/M-02'] }, async ({ page }) => {
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, floor: 'grass_block', slots: [{ item: 'bone_meal', count: 4 }] })
  await useOnto(page, cell(8, 6))
  await usedOne(page, 'bone_meal', 4)
  await advance(page, 1)
  const world = await readSave(page)
  let plants = 0
  for (let x = 0; x < 16; x += 1) {
    for (let z = 0; z < 16; z += 1) {
      const saved = world.blockAt('overworld', cell(x, z))
      if (saved !== 'not-saved' && saved.block !== 'air') plants += 1
    }
  }
  expect(plants, 'plants on the grass').toBeGreaterThan(0)
})

for (const { crop, seed, soil, harvest } of [
  { crop: 'wheat_crop', seed: 'wheat_seeds', soil: 'farmland', harvest: 'wheat' },
  { crop: 'nether_wart_crop', seed: 'nether_wart', soil: 'soul_sand', harvest: 'nether_wart' },
] as const) {
  test(`M-03 ${seed} can be planted and grows`, { tag: ['@catalog:t1/M-03'] }, async ({ page }) => {
    const plant = cell(8, 6)
    await openPlatform(page, { player: { x: 8.5, z: 8.5 }, blocks: [put(cell(8, 6, Y - 1), soil)], slots: [{ item: seed, count: 3 }] })
    await useOnto(page, plant)
    const crops = await within(page, 3, () => growth(page), (list) => list.length > 0)
    expect(crops, `${seed} planted on ${soil}`).toMatchObject([{ crop, position: plant }])
    expect(countItem(await snapshot(page), seed), 'seeds left').toBe(2)
    await advance(page, 5)
    expect((await growth(page))[0]!.growthSecs, 'growth after five more seconds').toBeGreaterThan(crops[0]!.growthSecs + 4)
  })

  test(`M-03 ${crop} ripens and is harvested`, { tag: ['@catalog:t1/M-03'] }, async ({ page }) => {
    const plant = cell(8, 6)
    // Eight minutes is the whole growth; the save holds a plant with ten seconds to go.
    const [ripeAt, start] = [480, 470]
    await openPlatform(page, {
      player: { x: 8.5, z: 8.5 },
      blocks: [put(cell(8, 6, Y - 1), soil), put(plant, crop)],
      state: { crops: { crops: [cropAt(plant, crop, start)] } },
      slots: [{ item: 'stick', count: 1 }],
    })
    const ripe = await within(page, 20, async () => (await growth(page))[0]?.growthSecs, (secs) => secs === ripeAt)
    expect(ripe, 'growth when ripe').toBe(ripeAt)
    const broken = async (): Promise<number> => Number(await page.locator('#game-canvas').getAttribute('data-breaks-completed') ?? 0)
    const before = await broken()
    await lookAtPoint(page, { x: plant.x + 0.5, y: plant.y + 0.3, z: plant.z + 0.5 })
    await page.mouse.down()
    const after = await within(page, 5, broken, (count) => count > before)
    await page.mouse.up()
    expect(after, 'plants broken').toBe(before + 1)
    await walkTo(page, { x: plant.x + 0.5, y: Y, z: plant.z + 0.5 }, { until: async () => countItem(await snapshot(page), harvest) > 0 })
    expect(await within(page, 5, async () => countItem(await snapshot(page), harvest), (count) => count > 0), `${harvest} harvested`).toBeGreaterThan(0)
    expect((await readSave(page)).blockAt('overworld', plant), 'where the plant stood').toMatchObject({ block: 'air' })
  })
}

/** How many blocks of `block` stand on top of each base. */
const heights = async (page: Page, bases: ReadonlyArray<BlockAt>, block: BlockType): Promise<number> => {
  const world = await readSave(page)
  return bases.reduce((total, base) => {
    let height = 0
    for (let y = base.y; y < base.y + 5; y += 1) {
      const saved = world.blockAt('overworld', { ...base, y })
      if (saved === 'not-saved' || saved.block !== block) break
      height += 1
    }
    return total + height
  }, 0)
}

// At its last age a plant grows at its next random tick, which comes about once a minute.
const RIPE: BlockStateValues = { age: 15 }
for (const { block, near, waterRow, lacking } of [
  { block: 'sugar_cane', near: 'beside water', waterRow: true, lacking: 'away from water' },
  { block: 'cactus', near: 'on open sand', waterRow: false, lacking: 'against a block' },
] as const) {
  test(`M-04 ${block} grows ${near} and not past three blocks`, { tag: ['@catalog:t1/M-04'] }, async ({ page }) => {
    const growing = [1, 3, 5, 7, 9, 11, 13].map((x) => cell(x, 3))
    const full = [1, 3, 5, 7, 9, 11, 13].map((x) => cell(x, 12))
    const starved = [1, 3, 5, 11, 13].map((x) => cell(x, 7))
    await openPlatform(page, {
      player: { x: 8.5, z: 7.5 },
      floor: 'sand',
      blocks: [
        ...fill(cell(0, 0, Y - 2), cell(15, 15, Y - 2), 'stone'),
        ...(waterRow ? [...fill(cell(0, 2, Y - 1), cell(15, 2, Y - 1), 'water'), ...fill(cell(0, 13, Y - 1), cell(15, 13, Y - 1), 'water')] : []),
        ...[...growing, ...starved].map((at) => put(at, block, RIPE)),
        ...(waterRow ? [] : starved.map((at) => put({ ...at, z: at.z + 1 }, 'stone'))),
        ...full.flatMap((at) => [0, 1, 2].map((dy) => put({ ...at, y: at.y + dy }, block, RIPE))),
      ],
    })
    await advance(page, 180)
    expect(await heights(page, full, block), 'plants already three blocks tall').toBe(full.length * 3)
    expect(await heights(page, starved, block), `plants ${lacking}, one block tall at the start`).toBeLessThanOrEqual(starved.length)
    expect(await heights(page, growing, block), 'plants one block tall at the start').toBeGreaterThan(growing.length + 2)
  })
}

test('M-04 a mushroom grows huge with room above it and not without', { tag: ['@catalog:t1/M-04'] }, async ({ page }) => {
  const [open, covered] = [cell(6, 5), cell(11, 5)]
  await openPlatform(page, {
    player: { x: 8.5, z: 7.5 },
    floor: 'dirt',
    blocks: [put(open, 'brown_mushroom'), put(covered, 'brown_mushroom'), put({ ...covered, y: Y + 1 }, 'stone')],
    slots: [{ item: 'bone_meal', count: 64 }],
  })
  // Two uses in five grow it, so twenty that all fail are out of the question.
  for (const at of [covered, open]) {
    for (let use = 0; use < 20; use += 1) await click(page, { x: at.x + 0.5, y: at.y + 0.4, z: at.z + 0.5 })
  }
  await advance(page, 1)
  const world = await readSave(page)
  expect(world.blockAt('overworld', covered), 'the covered mushroom').toMatchObject({ block: 'brown_mushroom' })
  expect(world.blockAt('overworld', { ...open, y: Y + 3 }), 'three blocks above the open mushroom').not.toMatchObject({ block: 'air' })
})

test('M-05 crops near water grow faster than crops far from it', { tag: ['@catalog:t1/M-05'] }, async ({ page }) => {
  const rows = [2, 4, 6, 8, 10, 12]
  const [near, far] = [rows.map((z) => cell(1, z)), rows.map((z) => cell(14, z))]
  await openPlatform(page, {
    player: { x: 8.5, z: 8.5 },
    blocks: [
      ...fill(cell(0, 0, Y - 2), cell(15, 15, Y - 2), 'stone'),
      ...fill(cell(0, 0, Y - 1), cell(0, 15, Y - 1), 'water'),
      ...[...near, ...far].flatMap((at) => [put({ ...at, y: Y - 1 }, 'farmland'), put(at, 'potato_crop')]),
    ],
    state: { crops: { crops: [...near, ...far].map((at) => cropAt(at, 'potato_crop')) } },
  })
  await advance(page, 90)
  const crops = await growth(page)
  const sum = (cells: ReadonlyArray<BlockAt>): number => crops
    .filter(({ position }) => cells.some((at) => Number(position.x) === at.x && Number(position.z) === at.z))
    .reduce((total, { growthSecs }) => total + growthSecs, 0)
  expect(crops, 'every crop is still there').toHaveLength(near.length + far.length)
  expect(sum(near), 'growth near water against growth far from it').toBeGreaterThan(sum(far) * 1.2)
})

type Vehicle = { readonly type: 'boat' | 'minecart'; readonly position: BlockAt }
const vehicles = async (page: Page): Promise<ReadonlyArray<Vehicle>> => {
  const { boat } = await observe<{ readonly boat: { readonly position: BlockAt } | null }>(page, 'gameplay.boatWaterSnapshot')
  const { cart } = await observe<{ readonly cart: { readonly position: BlockAt } | null }>(page, 'gameplay.railTrackSnapshot')
  return [
    ...(boat === null ? [] : [{ type: 'boat' as const, position: boat.position }]),
    ...(cart === null ? [] : [{ type: 'minecart' as const, position: cart.position }]),
  ]
}

for (const { item, type } of [{ item: 'oak_boat', type: 'boat' }, { item: 'minecart', type: 'minecart' }] as const) {
  test(`N-03 a ${type} comes back as one item after getting off and breaking it`, { tag: ['@catalog:t1/N-03'] }, async ({ page }) => {
    const at = cell(8, 6)
    await openPlatform(page, {
      player: { x: 8.5, z: 8.5 },
      blocks: type === 'minecart' ? fill(cell(8, 4), cell(8, 7), 'rail') : [],
      slots: [{ item, count: 1 }],
    })
    await click(page, { x: at.x + 0.5, y: at.y + 0.1, z: at.z + 0.5 })
    await expect(page.locator('body')).toHaveAttribute('data-vehicle-result', `placed-${type}`)
    expect(countItem(await snapshot(page), item), 'the item is spent').toBe(0)
    const [placed] = await vehicles(page)
    expect(placed).toMatchObject({ type })
    // Boarding needs the player within two blocks.
    await walkTo(page, { ...placed!.position, y: Y }, { within: 1.5 })
    await page.mouse.down({ button: 'right' })
    await advance(page, 0.1)
    await page.mouse.up({ button: 'right' })
    await advance(page, 1)
    const seat = (await vehicles(page))[0]!.position
    const rider = await feet(page)
    expect(Math.hypot(rider.x - seat.x, rider.z - seat.z), 'the rider sits in it').toBeLessThan(0.5)
    await page.keyboard.down('ShiftLeft')
    await advance(page, 0.1)
    await page.keyboard.up('ShiftLeft')
    await advance(page, 1)
    await page.keyboard.down('KeyS')
    await advance(page, 0.5)
    await page.keyboard.up('KeyS')
    const [left, walker] = [(await vehicles(page))[0]!.position, await feet(page)]
    expect(Math.hypot(walker.x - left.x, walker.z - left.z), 'how far the player walks from it after pressing Shift to get off').toBeGreaterThan(1)

    const has = async (): Promise<boolean> => countItem(await snapshot(page), item) > 0
    for (let hit = 0; hit < 12 && (await vehicles(page)).length > 0; hit += 1) {
      const { position } = (await vehicles(page))[0]!
      await click(page, { x: position.x, y: position.y + 0.3, z: position.z }, 'left')
      await advance(page, 0.6)
    }
    expect(await vehicles(page), `the ${type} is broken`).toEqual([])
    await walkTo(page, { ...seat, y: Y }, { until: has })
    expect(await within(page, 5, async () => countItem(await snapshot(page), item), (count) => count > 0), `${item} returned`).toBe(1)
  })
}

test('N-04 a boat and a minecart stay where they were left', { tag: ['@catalog:t1/N-04'] }, async ({ page }) => {
  await openPlatform(page, {
    player: { x: 8.5, z: 11.5 },
    blocks: fill(cell(6, 6), cell(6, 10), 'rail'),
    slots: [{ item: 'oak_boat', count: 1 }, { item: 'minecart', count: 1 }],
  })
  await click(page, { x: 11.5, y: Y, z: 9.5 })
  await expect(page.locator('body')).toHaveAttribute('data-vehicle-result', 'placed-boat')
  await page.keyboard.press('Digit2')
  await click(page, { x: 6.5, y: Y + 0.1, z: 9.5 })
  await expect(page.locator('body')).toHaveAttribute('data-vehicle-result', 'placed-minecart')
  await walkTo(page, { x: 14.5, y: Y, z: 1.5 }, { within: 1, timeoutMs: 60_000 })
  // A new minecart rolls a little before it rests.
  await advance(page, 10)
  const before = await vehicles(page)
  expect(before.map(({ type }) => type)).toEqual(['boat', 'minecart'])
  const saved = (await readSave(page)).state.vehicles ?? []
  expect(saved.map(({ type }) => type).sort(), 'both are in the save').toEqual(['boat', 'minecart'])

  await page.reload()
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await advance(page, 5)
  const after = await vehicles(page)
  expect(after.map(({ type }) => type)).toEqual(['boat', 'minecart'])
  for (const [index, { type, position }] of before.entries()) {
    const now = after[index]!.position
    expect(Math.hypot(now.x - position.x, now.y - position.y, now.z - position.z), `how far the ${type} moved`).toBeLessThan(0.5)
  }
})
