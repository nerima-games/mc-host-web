import { expect, type Page } from '@playwright/test'

import type { ObservedColumn } from '../../../../apps/web/qa-world-observation'
import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, feet, horizontalDistance, walkTo } from '../../../drivers/navigate'
import { blockNamesOf, cellsOf, shoreHeights } from '../../../helpers/world-columns'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { advance, click, columnsHere, expectApprovedImage, openSite, settledView, type Dimension } from './s07-worldgen-scene'

// Places of the fixture's world seed 20260728, the seed e2e/world-rosters.e2e.ts pins too.

/** Steep enough that the view ends inside the nine chunks around the player. */
const LOOK_DOWN = -70 * Math.PI / 180

/** Over the caverns and the island, which reach on past those chunks. */
const LOOK_OUT = -50 * Math.PI / 180

/** Stands on one block of glass in the air and looks down, so that neither the sky nor that block is in the picture. */
const openAbove = (page: Page, at: BlockAt, quarterTurns: number, dimension: Dimension = 'overworld', pitch: number = LOOK_DOWN): Promise<void> => openSite(page, {
  at,
  yaw: quarterTurns * Math.PI / 2,
  pitch,
  dimension,
  blocks: [{ dimension, at: { x: Math.floor(at.x), y: at.y - 1, z: Math.floor(at.z) }, block: 'glass' }],
})

const PLANTS = /(_leaves|_log|_mushroom|grass|fern|poppy|dandelion|cactus|sugar_cane|lily_pad|flower|tulip|orchid|bush|sapling)$/u
const SURFACE_PLANT = (block: string): boolean => block !== 'grass_block' && PLANTS.test(block)

/** The highest block of a column that is neither air nor a plant. */
const surfaceOf = (column: ObservedColumn): string =>
  column.runs.findLast(([block]) => block !== 'air' && !SURFACE_PLANT(block))![0]
const groundHeight = (column: ObservedColumn): number =>
  cellsOf(column).findLastIndex((block) => block !== 'air' && block !== 'water' && !SURFACE_PLANT(block))

const tally = (values: ReadonlyArray<string>): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

const attach = (name: string, value: unknown): Promise<void> =>
  test.info().attach(name, { body: JSON.stringify(value), contentType: 'application/json' })

type BiomeSite = {
  readonly biome: string
  /** The chunk biome ids that only this terrain biome produces. */
  readonly ids: ReadonlyArray<string>
  /** What Minecraft covers most of this ground with. */
  readonly surface: ReadonlyArray<string>
  readonly at: BlockAt
  readonly quarterTurns: number
  /** Where the usual angle would reach past the loaded chunks. */
  readonly pitch?: number
  /** Water moves from frame to frame, so a view full of it has no baseline. */
  readonly moving?: true
}

const BIOMES: ReadonlyArray<BiomeSite> = [
  { biome: 'PLAINS', ids: ['plains', 'sunflower_plains'], surface: ['grass_block'], at: { x: 316.5, y: 106, z: -131.5 }, quarterTurns: 3 },
  { biome: 'DESERT', ids: ['desert'], surface: ['sand'], at: { x: -247.5, y: 83, z: -139.5 }, quarterTurns: 3 },
  { biome: 'FOREST', ids: ['forest', 'birch_forest', 'dark_forest'], surface: ['grass_block'], at: { x: -707.5, y: 103, z: 764.5 }, quarterTurns: 3, pitch: -76 * Math.PI / 180 },
  { biome: 'FLOWER_FOREST', ids: ['flower_forest'], surface: ['grass_block'], at: { x: 252.5, y: 87, z: -55.5 }, quarterTurns: 2 },
  { biome: 'OCEAN', ids: ['ocean', 'cold_ocean', 'lukewarm_ocean', 'warm_ocean', 'deep_ocean', 'deep_cold_ocean', 'deep_frozen_ocean'], surface: ['water'], at: { x: 8.5, y: 71, z: 8.5 }, quarterTurns: 0, moving: true },
  { biome: 'MOUNTAINS', ids: ['meadow', 'jagged_peaks', 'stony_peaks', 'windswept_hills', 'windswept_gravelly_hills', 'windswept_forest', 'cherry_grove'], surface: ['grass_block', 'stone', 'snow', 'gravel'], at: { x: 340.5, y: 97, z: 468.5 }, quarterTurns: 1 },
  { biome: 'SNOW', ids: ['snowy_plains', 'ice_spikes'], surface: ['snow', 'snow_block'], at: { x: -195.5, y: 94, z: 188.5 }, quarterTurns: 0 },
  { biome: 'SWAMP', ids: ['swamp', 'mangrove_swamp'], surface: ['grass_block'], at: { x: -536.5, y: 86, z: 1024.5 }, quarterTurns: 3 },
  { biome: 'JUNGLE', ids: ['jungle', 'sparse_jungle', 'bamboo_jungle'], surface: ['grass_block'], at: { x: -3.5, y: 84, z: -451.5 }, quarterTurns: 3 },
  { biome: 'BEACH', ids: ['beach', 'snowy_beach'], surface: ['sand'], at: { x: -503.5, y: 80, z: 136.5 }, quarterTurns: 0, moving: true },
  { biome: 'RIVER', ids: ['river', 'frozen_river'], surface: ['water'], at: { x: 539.5, y: 82, z: -128.5 }, quarterTurns: 1, moving: true },
  { biome: 'TAIGA', ids: ['taiga', 'old_growth_pine_taiga', 'old_growth_spruce_taiga'], surface: ['grass_block', 'podzol'], at: { x: 284.5, y: 93, z: 12.5 }, quarterTurns: 3 },
  { biome: 'SAVANNA', ids: ['savanna', 'savanna_plateau', 'windswept_savanna'], surface: ['grass_block'], at: { x: -451.5, y: 90, z: -451.5 }, quarterTurns: 1 },
]

const columnsOf = async (page: Page, { biome, ids }: BiomeSite): Promise<ReadonlyArray<ObservedColumn>> => {
  const columns = (await columnsHere(page)).filter((column) => ids.includes(column.biome))
  expect(columns.length, `${biome} columns around the player`).toBeGreaterThan(256)
  return columns
}

for (const site of BIOMES) {
  test(`K-01 ${site.biome} has the ground of its biome`, { tag: ['@catalog:t1/K-01'] }, async ({ page }) => {
    await openAbove(page, site.at, site.quarterTurns, 'overworld', site.pitch)
    const surfaces = (await columnsOf(page, site)).map(surfaceOf)
    // A beach is half sea; its ground is what is dry.
    const counts = tally(site.biome === 'BEACH' ? surfaces.filter((block) => block !== 'water') : surfaces)
    await attach('surfaces.json', counts)
    const [most] = Object.entries(counts).sort(([, left], [, right]) => right - left)[0]!
    expect(site.surface, `${site.biome} is mostly ${most}: ${JSON.stringify(counts)}`).toContain(most)

    const image = await settledView(page, site)
    if (site.moving === true) await test.info().attach(`K-01-${site.biome}.png`, { body: image, contentType: 'image/png' })
    else await expectApprovedImage(`K-01-${site.biome}`, image)
  })
}

// The lake and the sea are the ones e2e/world-rosters.e2e.ts pins; the river is the closest to the origin.
const SHORES = [
  { water: 'lake', biome: undefined, at: { x: 315.5, y: 96, z: -130.5 }, quarterTurns: 0 },
  { water: 'river', biome: 'river', at: { x: 539.5, y: 82, z: -128.5 }, quarterTurns: 1 },
  { water: 'sea', biome: 'beach', at: { x: -503.5, y: 80, z: 136.5 }, quarterTurns: 0 },
] as const

for (const { water, biome, at, quarterTurns } of SHORES) {
  test(`K-02 the shore of a ${water} rises gently`, { tag: ['@catalog:t1/K-02'] }, async ({ page }) => {
    await openAbove(page, at, quarterTurns)
    const columns = await columnsHere(page)
    const wet = columns.filter((column) => surfaceOf(column) === 'water')
    expect(wet.length, 'columns of open water').toBeGreaterThan(20)
    if (biome !== undefined) expect(columns.map((column) => column.biome), 'biomes around the player').toContain(biome)

    const heights = shoreHeights(columns)
    await attach('shore-heights.json', tally(heights.map(String)))
    await test.info().attach(`K-02-${water}.png`, { body: await settledView(page, { moving: true }), contentType: 'image/png' })
    expect(heights.length, 'dry columns beside the water').toBeGreaterThan(10)
    const gentle = heights.filter((height) => height >= 0 && height <= 3).length / heights.length
    expect(gentle, `share of the shore at most 3 blocks above the water, of heights ${JSON.stringify(tally(heights.map(String)))}`).toBeGreaterThanOrEqual(0.9)
  })
}

const columnAt = (columns: ReadonlyArray<ObservedColumn>, x: number, z: number): ReadonlyArray<string> =>
  cellsOf(columns.find((column) => column.x === Math.floor(x) && column.z === Math.floor(z))!)

/** Walks the straight way and checks that the player got there without leaving the floor's level. */
const passThrough = async (page: Page, from: BlockAt, to: BlockAt): Promise<void> => {
  await ensurePointerLock(page)
  // Beyond 4 blocks `walkTo` turns with the key held and drifts off the line, so the way is cut into shorter legs.
  const legs = Math.ceil(horizontalDistance(from, to) / 3)
  for (let leg = 1; leg <= legs; leg += 1) {
    const stop = { x: from.x + (to.x - from.x) * leg / legs, y: to.y, z: from.z + (to.z - from.z) * leg / legs }
    expect(await walkTo(page, stop, { within: 0.6, timeoutMs: 30_000 }), `walked leg ${String(leg)} of ${String(legs)}`).toBe(true)
  }
  const end = await feet(page)
  expect(horizontalDistance(from, end), 'metres walked').toBeGreaterThan(horizontalDistance(from, to) - 1)
  expect(Math.abs(end.y - to.y), 'height of the floor at the far end').toBeLessThanOrEqual(1)
}

test('K-03 a cave can be entered and walked through', { tag: ['@catalog:t1/K-03'] }, async ({ page }) => {
  const from = { x: 901.5, y: 6, z: -418.5 }
  const to = { x: 917.5, y: 6, z: -418.5 }
  // Caves are dark; the lamp is set in the floor in view, off the way through. Further to the right the view leaves the loaded chunks.
  await openSite(page, { at: from, yaw: -10 * Math.PI / 180, pitch: -25 * Math.PI / 180, blocks: [{ dimension: 'overworld', at: { x: 903, y: 5, z: -423 }, block: 'glowstone' }] })
  const columns = await columnsHere(page)
  for (let x = from.x; x <= to.x; x += 1) {
    const cells = columnAt(columns, x, from.z)
    expect(cells.slice(from.y, from.y + 2), `room to stand at x ${String(x)}`).toEqual(['air', 'air'])
    expect(cells.slice(from.y + 2).filter((block) => block !== 'air' && block !== 'water').length, `rock overhead at x ${String(x)}`).toBeGreaterThan(8)
  }
  const image = await settledView(page)
  await passThrough(page, from, to)
  await expectApprovedImage('K-03-cave', image)
})

test('K-03 a ravine can be entered and walked through', { tag: ['@catalog:t1/K-03'] }, async ({ page }) => {
  const from = { x: 925.5, y: 21, z: -444.5 }
  const to = { x: 925.5, y: 21, z: -430.5 }
  await openSite(page, { at: from })
  const columns = await columnsHere(page)
  expect(columnAt(columns, from.x, from.z).slice(from.y).every((block) => block === 'air'), 'open sky above the ravine floor').toBe(true)
  for (const side of [-6, 6]) {
    const wall = columns.find((column) => column.x === Math.floor(from.x) + side && column.z === Math.floor(from.z))!
    expect(groundHeight(wall) - from.y, `height of the wall ${String(side)} blocks to the side`).toBeGreaterThanOrEqual(12)
  }
  await passThrough(page, from, to)

  // From above the gap: both walls and the ground they cut through.
  await openAbove(page, { x: 925.5, y: 74, z: -444.5 }, 2)
  await expectApprovedImage('K-03-ravine', await settledView(page))
})

/** Where Minecraft 1.21 places each ore, cut to this world's lowest layer 0; a vein can reach a little past its centre. */
const ORE_HEIGHTS: Record<string, readonly [lowest: number, highest: number]> = {
  coal: [0, 256], iron: [0, 256], copper: [0, 112], gold: [0, 32], redstone: [0, 15], lapis: [0, 64], diamond: [0, 16], emerald: [0, 256],
}
const VEIN_REACH = 3
const oreOf = (block: string): string | undefined => /^(?:deepslate_)?(.+)_ore$/u.exec(block)?.[1]

/** The height of every ore block in columns of block names, lowest first. */
const oreHeights = (columns: ReadonlyArray<ReadonlyArray<string>>): Record<string, number[]> => {
  const heights: Record<string, number[]> = {}
  for (const cells of columns) {
    for (const [y, block] of cells.entries()) {
      const ore = oreOf(block)
      if (ore !== undefined) (heights[ore] ??= []).push(y)
    }
  }
  for (const at of Object.values(heights)) at.sort((left, right) => left - right)
  return heights
}

test('K-04 each ore lies at its own heights in the saved chunks', { tag: ['@catalog:t1/K-04'] }, async ({ page }) => {
  // Four grass blocks of one height meet at this chunk corner.
  const corner = { x: 336, y: 93, z: -144 }
  await openSite(page, { at: { x: corner.x + 0.5, y: corner.y + 1, z: corner.z + 0.5 }, slots: [{ item: 'diamond_shovel' }] })
  const columns = await columnsHere(page)
  await ensurePointerLock(page)
  // Breaking one block in each chunk is what makes the host save the chunk.
  const dug = [[-1, 0], [0, -1], [-1, -1], [0, 0]].map(([dx, dz]) => ({ x: corner.x + dx!, y: corner.y, z: corner.z + dz! }))
  for (const at of dug) {
    await click(page, { x: at.x + 0.5, y: at.y + 1, z: at.z + 0.5 }, 'left', 1)
    await advance(page, 0.3)
  }
  const saved = await readSave(page)
  for (const at of dug) expect(saved.blockAt('overworld', at), `the dug block at ${JSON.stringify(at)}`).toMatchObject({ block: 'air' })

  const stored: string[][] = []
  for (let x = corner.x - 16; x < corner.x + 16; x += 1) {
    for (let z = corner.z - 16; z < corner.z + 16; z += 1) {
      stored.push(Array.from({ length: 256 }, (_, y) => {
        const cell = saved.blockAt('overworld', { x, y, z })
        if (cell === 'not-saved') throw new Error(`the host did not save the chunk of ${String(x)},${String(z)}`)
        return cell.block
      }))
    }
  }
  const inSavedChunks = columns.filter(({ x, z }) => x >= corner.x - 16 && x < corner.x + 16 && z >= corner.z - 16 && z < corner.z + 16)
  expect(oreHeights(stored), 'ores in the four saved chunks against the same chunks in the game').toEqual(oreHeights(inSavedChunks.map(cellsOf)))

  // Four chunks can lack a rare ore, so the kinds and heights are read from all nine around the player.
  const heights = oreHeights(columns.map(cellsOf))
  const ranges = Object.fromEntries(Object.entries(heights).map(([ore, at]) => [ore, { blocks: at.length, lowest: Math.min(...at), highest: Math.max(...at) }]))
  await attach('ores.json', ranges)
  // Emeralds are for mountains, and this is a plain.
  expect(Object.keys(ranges), 'ores around the player').toEqual(expect.arrayContaining(['coal', 'iron', 'copper', 'gold', 'redstone', 'lapis', 'diamond']))
  for (const [ore, { lowest, highest }] of Object.entries(ranges)) {
    const allowed = ORE_HEIGHTS[ore]
    expect(allowed, `${ore} ore is one Minecraft generates in the overworld`).toBeDefined()
    expect(lowest, `lowest ${ore} ore`).toBeGreaterThanOrEqual(allowed![0])
    expect(highest, `highest ${ore} ore`).toBeLessThanOrEqual(allowed![1] + VEIN_REACH)
  }
})

const TREES = [
  { biome: 'FOREST', trees: ['oak_log', 'birch_log', 'dark_oak_log'], plants: ['tall_grass', 'poppy', 'dandelion'] },
  { biome: 'TAIGA', trees: ['spruce_log'], plants: ['fern'] },
  { biome: 'JUNGLE', trees: ['jungle_log'], plants: ['tall_grass', 'fern'] },
  { biome: 'SAVANNA', trees: ['acacia_log'], plants: ['tall_grass'] },
  { biome: 'SWAMP', trees: ['oak_log'], plants: ['lily_pad'] },
  { biome: 'DESERT', trees: [], plants: ['cactus'] },
] as const

for (const { biome, trees, plants } of TREES) {
  test(`K-05 ${biome} grows its own trees and plants`, { tag: ['@catalog:t1/K-05'] }, async ({ page }) => {
    const site = BIOMES.find((candidate) => candidate.biome === biome)!
    await openAbove(page, site.at, site.quarterTurns, 'overworld', site.pitch)
    const blocks = blockNamesOf(await columnsOf(page, site))
    const logs = [...blocks].filter((block) => block.endsWith('_log'))
    await attach('growth.json', [...blocks].filter(SURFACE_PLANT))
    for (const plant of plants) expect(blocks.has(plant), `${plant} in ${biome}`).toBe(true)
    expect(logs.filter((log) => !(trees as ReadonlyArray<string>).includes(log)), `trees that do not belong in ${biome}`).toEqual([])
    if (trees.length > 0) expect(logs.length, `trees in ${biome}`).toBeGreaterThan(0)
    // The view K-01 takes here also shows the trees and plants, so one approval covers both.
    await expectApprovedImage(`K-01-${biome}`, await settledView(page))
  })
}

test('K-07 terrain and a temple run on across chunk borders', { tag: ['@catalog:t1/K-07'] }, async ({ page }) => {
  await openAbove(page, { x: -611.5, y: 89, z: 2452.5 }, 0)
  const terrain = await columnsHere(page)
  const ground = new Map(terrain.map((column) => [`${String(column.x)},${String(column.z)}`, groundHeight(column)]))
  const steps = { border: [] as number[], inside: [] as number[] }
  for (const { x, z } of terrain) {
    for (const [nx, nz, border] of [[x + 1, z, (x + 1) % 16 === 0], [x, z + 1, (z + 1) % 16 === 0]] as const) {
      const next = ground.get(`${String(nx)},${String(nz)}`)
      if (next !== undefined) steps[border ? 'border' : 'inside'].push(Math.abs(next - ground.get(`${String(x)},${String(z)}`)!))
    }
  }
  const mean = (values: ReadonlyArray<number>): number => values.reduce((sum, value) => sum + value, 0) / values.length
  await attach('steps.json', { border: mean(steps.border), inside: mean(steps.inside) })
  expect(steps.border.length, 'neighbours across a border').toBeGreaterThan(100)
  expect(mean(steps.border), 'mean step across a border against twice the step inside a chunk').toBeLessThanOrEqual(mean(steps.inside) * 2)
  expect(Math.max(...steps.border), 'tallest step across a border').toBeLessThanOrEqual(Math.max(...steps.inside) + 1)

  // The temple e2e/structures.e2e.ts pins: its lowest full layer is 21 blocks wide and crosses two borders.
  await openAbove(page, { x: -600.5, y: 92, z: 2438.5 }, 0)
  const temple = await columnsHere(page)
  const layer = Array.from({ length: 21 }, (_, index) => columnAt(temple, -611 + index, 2424)[77])
  expect(layer, 'the layer at y 77 from x -611 to -591, across x -608 and -592').toEqual(Array(21).fill('sandstone'))

  // High enough for three of its four edges; the fourth is behind the view from every place that loads the whole temple.
  // At the front of the glass, which would otherwise show at the bottom of so steep a view.
  await openAbove(page, { x: -600.5, y: 102, z: 2431.2 }, 0, 'overworld', -80 * Math.PI / 180)
  await expectApprovedImage('K-07-temple', await settledView(page))
})

test('K-09 the Nether has a floor, a roof and a lava sea', { tag: ['@catalog:t1/K-09'] }, async ({ page }) => {
  const from = { x: 40.5, y: 36, z: 40.5 }
  await openSite(page, { at: from, dimension: 'nether' })
  const columns = await columnsHere(page)
  for (const column of columns) {
    const cells = cellsOf(column)
    const where = `${String(column.x)},${String(column.z)}`
    expect(cells[0], `the bottom at ${where}`).toBe('bedrock')
    expect(cells.at(-1), `the top at ${where}`).toBe('bedrock')
    expect(cells.length, `the height of the roof at ${where}`).toBeGreaterThan(100)
  }
  const blocks = blockNamesOf(columns)
  expect(blocks.has('netherrack'), 'netherrack').toBe(true)
  expect(blocks.has('lava'), 'lava').toBe(true)
  const open = columns.filter((column) => column.runs.some(([block, height]) => block === 'air' && height >= 10)).length
  expect(open / columns.length, 'share of the columns with an open cavern').toBeGreaterThan(0.5)
  await passThrough(page, from, { x: 44.5, y: 35, z: 40.5 })

  await openAbove(page, { x: 20.5, y: 44, z: 20.5 }, 2, 'nether', LOOK_OUT)
  await expectApprovedImage('K-09-nether', await settledView(page))
})

test('K-09 the End is an island over the void', { tag: ['@catalog:t1/K-09'] }, async ({ page }) => {
  const from = { x: 8.5, y: 73, z: 8.5 }
  await openSite(page, { at: from, dimension: 'end' })
  const columns = await columnsHere(page)
  const land = columns.filter((column) => column.runs.some(([block]) => block === 'end_stone'))
  expect(land.length / columns.length, 'share of the columns with end stone').toBeGreaterThan(0.9)
  for (const { x, z, runs } of land) expect(runs[0]![0], `below the island at ${String(x)},${String(z)}`).toBe('air')
  await passThrough(page, from, { x: 13.5, y: 72, z: 8.5 })

  await openAbove(page, { x: -3.5, y: 89, z: -3.5 }, 0, 'end', LOOK_OUT)
  await expectApprovedImage('K-09-end', await settledView(page))
})
