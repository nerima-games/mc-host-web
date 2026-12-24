/**
 * The generated world as the host loaded it. Coordinates are places of the
 * host's fixed world seed 20260728, one of the seeds mc-worldgen's village
 * availability test pins.
 */
import { expect, test } from '@playwright/test'

import { blockNamesOf, buriedColumns, cellsOf, ravineColumns, shoreHeights, thinnestWaterFloor } from './helpers/world-columns'
import { observeAt, recordStateChanges, startWorld, stateChangesOf } from './helpers/world'

// Each of the 13 terrain biomes with a column where it generates, and the chunk
// biome ids that only that terrain biome produces.
const BIOME_SITES = [
  { biome: 'PLAINS', x: 328, z: -120, ids: ['plains', 'sunflower_plains'] },
  { biome: 'DESERT', x: -248, z: -120, ids: ['desert'] },
  { biome: 'FOREST', x: -696, z: 776, ids: ['forest', 'birch_forest', 'dark_forest'] },
  { biome: 'FLOWER_FOREST', x: 264, z: -56, ids: ['flower_forest'] },
  { biome: 'OCEAN', x: 8, z: 8, ids: ['ocean', 'cold_ocean', 'lukewarm_ocean', 'warm_ocean', 'deep_ocean', 'deep_cold_ocean', 'deep_frozen_ocean'] },
  { biome: 'MOUNTAINS', x: 328, z: 456, ids: ['meadow', 'jagged_peaks', 'stony_peaks', 'windswept_hills', 'windswept_gravelly_hills', 'windswept_forest', 'cherry_grove'] },
  { biome: 'SNOW', x: -184, z: 200, ids: ['snowy_plains', 'ice_spikes'] },
  { biome: 'SWAMP', x: 904, z: -440, ids: ['swamp', 'mangrove_swamp'] },
  { biome: 'JUNGLE', x: 8, z: -440, ids: ['jungle', 'sparse_jungle', 'bamboo_jungle'] },
  { biome: 'BEACH', x: -504, z: 136, ids: ['beach', 'snowy_beach'] },
  { biome: 'RIVER', x: -1016, z: 456, ids: ['river', 'frozen_river'] },
  { biome: 'TAIGA', x: 328, z: 456, ids: ['taiga', 'old_growth_pine_taiga', 'old_growth_spruce_taiga'] },
  { biome: 'SAVANNA', x: -440, z: -440, ids: ['savanna', 'savanna_plateau', 'windswept_savanna'] },
] as const

const LAKE = { x: 328, z: -120 }
const RIVER = { x: -1016, z: 456 }

test('loads every terrain biome', { tag: ['@ledger:content/biomes', '@ledger:worldgen/terrain-biomes'] }, async ({ page }, testInfo) => {
  // Thirteen far-apart sites are generated, streamed and meshed under software WebGL.
  test.setTimeout(180_000)
  await startWorld(page, `biomes-${crypto.randomUUID()}`)

  for (const site of BIOME_SITES) {
    const loaded = new Set((await observeAt(page, site.x, site.z)).map(({ biome }) => biome))
    expect(site.ids.filter((id) => loaded.has(id)), `${site.biome} at ${site.x},${site.z}: ${[...loaded].join(',')}`).not.toEqual([])
  }
  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('keeps a solid floor under water and grades the lake shore', { tag: '@ledger:worldgen/terrain-biomes' }, async ({ page }, testInfo) => {
  await startWorld(page, `shores-${crypto.randomUUID()}`)

  const river = await observeAt(page, RIVER.x, RIVER.z)
  const lake = await observeAt(page, LAKE.x, LAKE.z)

  expect(river.flatMap(cellsOf)).toContain('water')
  expect(lake.flatMap(cellsOf)).toContain('water')
  // mc-worldgen's carvers leave three blocks under water.
  expect(thinnestWaterFloor(river)).toBeGreaterThanOrEqual(3)
  expect(thinnestWaterFloor(lake)).toBeGreaterThanOrEqual(3)
  const heights = shoreHeights(lake)
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...heights)).toBeLessThanOrEqual(3)
  expect(new Set(heights).size).toBeGreaterThan(1)
  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('loads caves, a ravine, gravel deposits and every ore', { tag: '@ledger:worldgen/caves-ores' }, async ({ page }, testInfo) => {
  await startWorld(page, `caves-${crypto.randomUUID()}`)

  const cut = await observeAt(page, 904, -440)
  expect(buriedColumns(cut, 'air', 6)).toBeGreaterThan(0)
  expect(ravineColumns(cut, 6, 12)).toBeGreaterThan(0)

  const mountain = await observeAt(page, 328, 456)
  expect(buriedColumns([...cut, ...mountain], 'gravel', 6)).toBeGreaterThan(0)
  const blocks = blockNamesOf([...cut, ...mountain])
  for (const ore of ['coal', 'iron', 'copper', 'gold', 'redstone', 'lapis', 'diamond', 'emerald']) {
    expect(blocks.has(`${ore}_ore`) || blocks.has(`deepslate_${ore}_ore`), `${ore} ore`).toBe(true)
  }
  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('fills the same lake in two worlds of one seed', { tag: '@ledger:perf/fr-2.4' }, async ({ page }, testInfo) => {
  const lakeSurface = async (): Promise<string[]> => {
    await startWorld(page, `lake-${crypto.randomUUID()}`)
    return (await observeAt(page, LAKE.x, LAKE.z))
      .flatMap((column) => {
        const top = cellsOf(column).lastIndexOf('water')
        return top < 0 ? [] : [`${column.x},${top},${column.z}`]
      })
  }

  const first = await lakeSurface()
  const firstChanges = await stateChangesOf(page)
  const second = await lakeSurface()

  expect(first.length).toBeGreaterThan(0)
  expect(second).toEqual(first)
  recordStateChanges(testInfo, firstChanges + await stateChangesOf(page))
})
