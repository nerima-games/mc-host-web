import { expect, type Page } from '@playwright/test'
import { BlockAxis, BlockId, ChunkAxis, LocalAxis, blockTypeOfId, chunkCoord, type BlockType, type Dimension } from '@nerima-games/mc-kernel'
import { containerIdAt, rollStructureLootSlots, structureLootName, structureLootSeed } from '@nerima-games/mc-sim'
import { MOB_BIOME_SPAWN_TABLE } from '@nerima-games/mx-gameplay'
import {
  BIOMES,
  DEFAULT_TERRAIN_LEVELS,
  NATURAL_STRUCTURE_GRID,
  NoiseSeed,
  biomeAt,
  biomeFor,
  blockIndex,
  generateChunk,
  generateEndChunk,
  generateNetherChunk,
  naturalStructurePlansForChunk,
  netherStructureTerrainAt,
  ravineDepthAt,
  ravineDistanceAt,
  surfaceHeightAt,
  terrainColumnAt,
  type BiomeType,
  type NaturalStructureChunk,
  type NaturalStructureKind,
  type NaturalStructurePlan,
} from '@nerima-games/mc-worldgen'
import { Result } from 'effect'

import type { SessionState } from '../../../apps/web/session-persistence'
import { savedWorld } from '../../../test/fixtures/catalog-save'
import { lockPointer, lookAt } from '../../drivers/input'
import { readPixels } from '../../helpers/entity-stage'
import { readFixture } from '../../helpers/open-fixture'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { readSave } from './read-save'
import { openScene } from './save-fixture'
import { waitForWorld } from './sky-scene'

/** For a case that calls the generator itself and opens no page: the status converter refuses a passed case without a count. */
const noPageOpened = (): void => {
  test.info().annotations.push({ type: 'qa-state-changes', description: '0' })
}

/** `WORLD_SEED` in `apps/web/main.ts`: the seed every new world starts from. */
const SEED = NoiseSeed(20260728)
const CHUNK = 16

const nameOf = (id: number): BlockType => {
  const block = Result.getOrThrow(blockTypeOfId(BlockId(id)))
  if (block === undefined) throw new Error(`no block has id ${String(id)}`)
  return block
}
const biomeOf = (x: number, z: number): BiomeType =>
  biomeFor(SEED, BlockAxis(x), BlockAxis(z), surfaceHeightAt(SEED, BlockAxis(x), BlockAxis(z)), DEFAULT_TERRAIN_LEVELS)

const GENERATORS = { overworld: generateChunk, nether: generateNetherChunk, end: generateEndChunk }
const chunkAt = (dimension: Dimension, cx: number, cz: number): NaturalStructureChunk =>
  Result.getOrThrow(GENERATORS[dimension](SEED, chunkCoord(ChunkAxis(cx), ChunkAxis(cz))))

/** Squares of growing size around the origin, one ring after another. */
const rings = function* (radius: number): Generator<readonly [number, number]> {
  for (let ring = 0; ring <= radius; ring += 1) {
    for (let x = -ring; x <= ring; x += 1) {
      for (let z = -ring; z <= ring; z += 1) if (Math.max(Math.abs(x), Math.abs(z)) === ring) yield [x, z]
    }
  }
}

// G-12

const BIOME_SEARCH_CHUNKS = 500
const CHUNKS_PER_BIOME = 8

type Land = { readonly cx: number; readonly cz: number; readonly chunk: NaturalStructureChunk }

let biomeChunks: ReadonlyMap<BiomeType, ReadonlyArray<readonly [number, number]>> | undefined
/** The nearest chunks whose corners and middle all lie in the one biome. */
const chunksOfBiome = (biome: BiomeType): ReadonlyArray<Land> => {
  if (biomeChunks === undefined) {
    const found = new Map<BiomeType, Array<readonly [number, number]>>(BIOMES.map((name) => [name, []]))
    for (const [cx, cz] of rings(BIOME_SEARCH_CHUNKS)) {
      const at = biomeOf(cx * CHUNK + 8, cz * CHUNK + 8)
      const list = found.get(at)!
      if (list.length >= CHUNKS_PER_BIOME) continue
      if ([[0, 0], [15, 0], [0, 15], [15, 15]].every(([x, z]) => biomeOf(cx * CHUNK + x!, cz * CHUNK + z!) === at)) list.push([cx, cz])
      if ([...found.values()].every((chunks) => chunks.length >= CHUNKS_PER_BIOME)) break
    }
    biomeChunks = found
  }
  return biomeChunks.get(biome)!.map(([cx, cz]) => ({ cx, cz, chunk: chunkAt('overworld', cx, cz) }))
}

const count = (lands: ReadonlyArray<Land>, blocks: ReadonlySet<BlockType>): number =>
  lands.reduce((total, { chunk }) => total + chunk.blocks.reduce((sum, id) => sum + (id !== 0 && blocks.has(nameOf(id)) ? 1 : 0), 0), 0)

const GRASSY = new Set<BlockType>(['grass_block', 'dirt'])
/** What Java Edition puts on top of dry land in each biome. */
const GROUND: Readonly<Record<BiomeType, ReadonlySet<BlockType>>> = {
  PLAINS: GRASSY,
  FOREST: GRASSY,
  FLOWER_FOREST: GRASSY,
  SWAMP: GRASSY,
  JUNGLE: GRASSY,
  TAIGA: GRASSY,
  SAVANNA: GRASSY,
  DESERT: new Set<BlockType>(['sand']),
  BEACH: new Set<BlockType>(['sand']),
  OCEAN: new Set<BlockType>(['sand', 'gravel', 'dirt']),
  RIVER: new Set<BlockType>(['sand', 'gravel', 'dirt', 'grass_block']),
  MOUNTAINS: new Set<BlockType>(['stone', 'gravel', 'grass_block', 'snow']),
  SNOW: new Set<BlockType>(['snow', 'grass_block']),
}
const UNDERWATER = new Set<BlockType>(['sand', 'gravel', 'dirt'])
/** Caves, lakes and structures open a few columns. */
const GROUND_SHARE = 0.9
/** A sample that is mostly ravine says nothing about the ground. */
const RAVINE_SHARE = 0.5
/** Whether the generator's own ravine cuts this column. It cuts no ocean, and no column under water. */
const ravineCuts = (biome: BiomeType, wet: boolean, x: number, z: number): boolean =>
  biome !== 'OCEAN' && !wet && ravineDepthAt(ravineDistanceAt(SEED, x, z)) > 0

const LOGS = new Set<BlockType>(['oak_log'])
const WOODED = new Set<BiomeType>(['FOREST', 'FLOWER_FOREST', 'JUNGLE', 'TAIGA', 'SAVANNA', 'SWAMP'])
/** Java Edition grows a tree here only now and then, so neither answer is wrong for a few chunks. */
const TREES_UNJUDGED = new Set<BiomeType>(['PLAINS', 'MOUNTAINS', 'SNOW'])

const PLANTS: Readonly<Record<BiomeType, ReadonlyArray<BlockType>>> = {
  PLAINS: ['tall_grass', 'dandelion', 'poppy'],
  FOREST: ['tall_grass', 'dandelion', 'poppy'],
  FLOWER_FOREST: ['dandelion', 'poppy'],
  SWAMP: ['lily_pad', 'tall_grass', 'brown_mushroom', 'red_mushroom'],
  JUNGLE: ['tall_grass', 'fern'],
  TAIGA: ['fern', 'tall_grass'],
  SAVANNA: ['tall_grass'],
  DESERT: ['cactus'],
  OCEAN: ['kelp', 'seagrass'],
  RIVER: ['seagrass'],
  BEACH: [],
  MOUNTAINS: [],
  SNOW: [],
}

const FARM: ReadonlyArray<string> = ['cow', 'pig', 'sheep', 'chicken']
/**
 * Java Edition's animals, among those the game has: the `creature` spawners of each biome in
 * https://github.com/misode/mcmeta/tree/data/data/minecraft/worldgen/biome, with the squid and the drowned of the waters.
 * An empty list means that none of them spawns there.
 */
const ANIMALS: Readonly<Record<BiomeType, ReadonlyArray<string>>> = {
  PLAINS: FARM, FOREST: FARM, FLOWER_FOREST: FARM, SWAMP: FARM, JUNGLE: FARM, TAIGA: FARM, SAVANNA: FARM,
  MOUNTAINS: FARM, DESERT: [], BEACH: [], SNOW: [], OCEAN: ['squid', 'drowned'], RIVER: ['squid', 'drowned'],
}

type Colour = readonly [red: number, green: number, blue: number]
type Climate = {
  /** The names a chunk stores for the biome, all with this climate in Java Edition. */
  readonly names: ReadonlyArray<string>
  readonly temperature: number
  readonly dry?: true
  /** The colour grass is given; a swamp has two. */
  readonly grass: ReadonlyArray<Colour>
}

/**
 * Java Edition's climates (https://github.com/misode/mcmeta/tree/data/data/minecraft/worldgen/biome)
 * and grass colours (https://minecraft.wiki/w/Block_colors). Mountains have one climate for each kind of slope.
 */
const CLIMATES: Readonly<Record<BiomeType, readonly [Climate, ...ReadonlyArray<Climate>]>> = {
  PLAINS: [{ names: ['plains', 'sunflower_plains'], temperature: 0.8, grass: [[0x91, 0xBD, 0x59]] }],
  FOREST: [{ names: ['forest'], temperature: 0.7, grass: [[0x79, 0xC0, 0x5A]] }],
  FLOWER_FOREST: [{ names: ['flower_forest'], temperature: 0.7, grass: [[0x79, 0xC0, 0x5A]] }],
  SWAMP: [{ names: ['swamp'], temperature: 0.8, grass: [[0x6A, 0x70, 0x39], [0x4C, 0x76, 0x3C]] }],
  JUNGLE: [{ names: ['jungle', 'bamboo_jungle'], temperature: 0.95, grass: [[0x59, 0xC9, 0x3C]] }],
  TAIGA: [{ names: ['taiga', 'old_growth_spruce_taiga'], temperature: 0.25, grass: [[0x86, 0xB7, 0x83]] }],
  SAVANNA: [{ names: ['savanna', 'savanna_plateau', 'windswept_savanna'], temperature: 2, dry: true, grass: [[0xBF, 0xB7, 0x55]] }],
  DESERT: [{ names: ['desert'], temperature: 2, dry: true, grass: [[0xBF, 0xB7, 0x55]] }],
  BEACH: [{ names: ['beach'], temperature: 0.8, grass: [[0x91, 0xBD, 0x59]] }],
  OCEAN: [{ names: ['ocean', 'deep_ocean', 'cold_ocean', 'deep_cold_ocean', 'lukewarm_ocean', 'warm_ocean'], temperature: 0.5, grass: [[0x8E, 0xB9, 0x71]] }],
  RIVER: [{ names: ['river'], temperature: 0.5, grass: [[0x8E, 0xB9, 0x71]] }],
  MOUNTAINS: [
    { names: ['meadow'], temperature: 0.5, grass: [[0x83, 0xBB, 0x6D]] },
    { names: ['grove'], temperature: -0.2, grass: [[0x80, 0xB4, 0x97]] },
    { names: ['windswept_hills', 'windswept_forest', 'windswept_gravelly_hills'], temperature: 0.2, grass: [[0x8A, 0xB6, 0x89]] },
  ],
  SNOW: [{ names: ['snowy_plains', 'ice_spikes'], temperature: 0, grass: [[0x80, 0xB4, 0x97]] }],
}

const SNOW_TEMPERATURE = 0.15
/** Above this height it gets colder by `COOLING` a block, give or take `HEIGHT_NOISE` blocks (https://minecraft.wiki/w/Biome#Temperature). */
const COOLING_FROM_Y = 80
const COOLING = 0.00125
const HEIGHT_NOISE = 8

/** What falls on ground of this height in Java Edition, or `undefined` where its noise decides. */
const precipitationAt = ({ temperature, dry }: Climate, groundY: number): 'rain' | 'snow' | 'none' | undefined => {
  if (dry === true) return 'none'
  if (temperature < SNOW_TEMPERATURE) return 'snow'
  const snowLine = COOLING_FROM_Y + (temperature - SNOW_TEMPERATURE) / COOLING
  if (Math.abs(groundY - snowLine) <= HEIGHT_NOISE) return undefined
  return groundY > snowLine ? 'snow' : 'rain'
}

const EXACT_SEARCH_CHUNKS = 400
type Site = { readonly x: number; readonly z: number; readonly groundY: number; readonly climate: Climate }
const sites = new Map<BiomeType, Site>()
/** The middle of the nearest chunk that stores one of the biome's own names, on ground where Java Edition's weather is certain. */
const siteOf = (biome: BiomeType): Site => {
  const known = sites.get(biome)
  if (known !== undefined) return known
  const climates = CLIMATES[biome]
  const seen = new Set<string>()
  let tried = 0
  for (const [cx, cz] of rings(BIOME_SEARCH_CHUNKS)) {
    const [x, z] = [cx * CHUNK + 8, cz * CHUNK + 8]
    if (biomeOf(x, z) !== biome) continue
    if (tried >= EXACT_SEARCH_CHUNKS) break
    tried += 1
    const name = String(biomeAt(chunkAt('overworld', cx, cz), LocalAxis(8), LocalAxis(8)))
    seen.add(name)
    const groundY = Math.max(terrainColumnAt(SEED, BlockAxis(x), BlockAxis(z), DEFAULT_TERRAIN_LEVELS).surfaceY, DEFAULT_TERRAIN_LEVELS.seaLevel)
    const climate = climates.find(({ names }) => names.includes(name))
    if (climate === undefined || precipitationAt(climate, groundY) === undefined) continue
    const site = { x, z, groundY, climate }
    sites.set(biome, site)
    return site
  }
  throw new Error(`none of ${String(tried)} chunks of ${biome} is ${climates.flatMap(({ names }) => names).join(' or ')}; they are ${[...seen].join(', ')}`)
}

/** Opens a world whose player stands on a square of `block` that reaches `reach` blocks from the middle of the site. */
const standAt = async (page: Page, site: Site, floorY: number, block: BlockType, reach: number, scene: Partial<SessionState>): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const span = Array.from({ length: 2 * reach + 1 }, (_, index) => index - reach)
  await openScene(page, 'F01', {
    blocks: span.flatMap((dx) => span.map((dz) => ({ dimension: 'overworld' as const, at: { x: site.x + dx, y: floorY, z: site.z + dz }, block }))),
    state: {
      time: { ...state.time, ticks: 6000 },
      player: { feetPosition: { x: site.x + 0.5, y: floorY + 1, z: site.z + 0.5 }, yawRadians: 0, pitchRadians: 0 } as SessionState['player'],
      ...scene,
    },
  })
  await waitForWorld(page)
}

const GRASS_Y = 200
/** Left of the crosshair and clear of the hand and the HUD. */
const GRASS_CLIP = { x: 400, y: 280, width: 160, height: 160 }
type Tint = readonly [redToGreen: number, blueToGreen: number]
const tintOf = ([red, green, blue]: Colour): Tint => [Math.log(red / green), Math.log(blue / green)]
const between = (from: Tint, to: Tint): Tint => [to[0] - from[0], to[1] - from[1]]
const sizeOf = (tint: Tint): number => Math.hypot(...tint)

/** The mean colour of grass seen from above at noon, high over the biome. */
const grassSeenIn = async (page: Page, biome: BiomeType): Promise<Colour> => {
  await standAt(page, siteOf(biome), GRASS_Y, 'grass_block', 3, { weather: { weather: 'clear', remainingSecs: 6000 } })
  await lockPointer(page)
  await lookAt(page, 0, -Math.PI / 2 + 0.01)
  const pixels = await readPixels(page, GRASS_CLIP)
  const mean = (channel: number): number =>
    pixels.reduce((sum, value, index) => index % 4 === channel ? sum + value : sum, 0) / (pixels.length / 4)
  return [mean(0), mean(1), mean(2)]
}

const PLAINS_TINT = tintOf(CLIMATES.PLAINS[0].grass[0]!)
/** Half the smallest difference from plains that a biome with a colour of its own has. */
const SAME_TINT = Math.min(...Object.values(CLIMATES).flat().flatMap(({ grass }) => grass)
  .map((colour) => sizeOf(between(PLAINS_TINT, tintOf(colour)))).filter((size) => size > 0)) / 2

for (const biome of BIOMES) {
  const tag = { tag: '@catalog:t2/G-12' }

  test(`t2/G-12 ${biome} is generated`, tag, () => {
    noPageOpened()
    expect(chunksOfBiome(biome).length, `${biome} within ${String(BIOME_SEARCH_CHUNKS)} chunks of the origin`).toBeGreaterThan(0)
  })

  test(`t2/G-12 ${biome} has its own ground`, tag, () => {
    noPageOpened()
    const seen = new Map<string, number>()
    let right = 0
    let columns = 0
    let ravine = 0
    for (const { cx, cz, chunk } of chunksOfBiome(biome)) {
      for (let x = 0; x < CHUNK; x += 1) {
        for (let z = 0; z < CHUNK; z += 1) {
          if (biomeOf(cx * CHUNK + x, cz * CHUNK + z) !== biome) continue
          const y = terrainColumnAt(SEED, BlockAxis(cx * CHUNK + x), BlockAxis(cz * CHUNK + z), DEFAULT_TERRAIN_LEVELS).surfaceY
          const top = nameOf(chunk.blocks[blockIndex(x, y, z)]!)
          const wet = ['water', 'ice', 'kelp', 'seagrass'].includes(nameOf(chunk.blocks[blockIndex(x, y + 1, z)]!))
          columns += 1
          if (top === 'air' && ravineCuts(biome, wet, cx * CHUNK + x, cz * CHUNK + z)) {
            ravine += 1
            continue
          }
          if ((wet ? UNDERWATER : GROUND[biome]).has(top)) right += 1
          else seen.set(`${top}${wet ? ' under water' : ''}`, (seen.get(`${top}${wet ? ' under water' : ''}`) ?? 0) + 1)
        }
      }
    }
    test.info().annotations.push({ type: 'ravine-columns', description: `${biome}: ${String(ravine)} of ${String(columns)} columns left out` })
    expect(columns).toBeGreaterThan(0)
    expect(ravine / columns, 'share of columns a ravine cuts').toBeLessThanOrEqual(RAVINE_SHARE)
    expect(right / (columns - ravine), JSON.stringify([...seen])).toBeGreaterThanOrEqual(GROUND_SHARE)
  })

  test(`t2/G-12 ${biome} ${WOODED.has(biome) ? 'grows trees' : 'has no forest'}`, tag, () => {
    noPageOpened()
    test.skip(TREES_UNJUDGED.has(biome), 'not checked: trees are rare here in Java Edition, so a few chunks prove neither answer')
    const logs = count(chunksOfBiome(biome), LOGS)
    if (WOODED.has(biome)) expect(logs, 'log blocks').toBeGreaterThan(0)
    else expect(logs, 'log blocks').toBe(0)
  })

  test(`t2/G-12 ${biome} has its own plants`, tag, () => {
    noPageOpened()
    test.skip(PLANTS[biome].length === 0, 'not checked: this biome has no plant of its own among the blocks the game has')
    expect(count(chunksOfBiome(biome), new Set(PLANTS[biome])), PLANTS[biome].join(', ')).toBeGreaterThan(0)
  })

  test(`t2/G-12 ${biome} is home to its animals`, tag, () => {
    noPageOpened()
    const animals = new Set([...FARM, 'squid', 'drowned'])
    const spawned = MOB_BIOME_SPAWN_TABLE[biome].map(String).filter((kind) => animals.has(kind))
    expect([...spawned].sort()).toEqual([...ANIMALS[biome]].sort())
  })

  test(`t2/G-12 ${biome} has its own rain or snow`, tag, async ({ page }) => {
    const site = siteOf(biome)
    await standAt(page, site, site.groundY, 'stone', 0, { weather: { weather: 'rain', remainingSecs: 6000 } })
    // The second answer comes after a whole frame in the loaded world.
    await callQa(page, 'gameplay.snapshot')
    const { weather } = await callQa<{ readonly weather: { readonly weather: string } }>(page, 'gameplay.snapshot')
    expect(weather.weather).toBe('rain')
    const canvas = page.locator('#game-canvas')
    const expected = precipitationAt(site.climate, site.groundY)
    expect(await canvas.getAttribute('data-weather-precipitation'), `at ${JSON.stringify(site)}`).toBe(expected)
    const particles = Number(await canvas.getAttribute('data-weather-particles'))
    if (expected === 'none') expect(particles).toBe(0)
    else expect(particles).toBeGreaterThan(0)
  })

  test(`t2/G-12 ${biome} has its own grass colour`, tag, async ({ page }) => {
    const reference: BiomeType = biome === 'PLAINS' ? 'JUNGLE' : 'PLAINS'
    const from = tintOf(await grassSeenIn(page, reference))
    const seen = between(from, tintOf(await grassSeenIn(page, biome)))
    const wanted = siteOf(biome).climate.grass.map((colour) => between(tintOf(siteOf(reference).climate.grass[0]!), tintOf(colour)))
    // The texture and the light are the same in both pictures, so only the biome's tint can move the colour.
    const right = wanted.some((tint) => sizeOf(tint) === 0
      ? sizeOf(seen) < SAME_TINT
      : sizeOf(between(tint, seen)) < sizeOf(seen))
    expect(right, `from ${reference} the colour moves by ${seen.join(', ')} and not by ${wanted.map((tint) => tint.join(', ')).join(' or ')}`).toBe(true)
  })
}

// G-13

const STRUCTURE_SEARCH_REGIONS = 12
const PLANS_PER_KIND = 3
const DIMENSION_OF: Partial<Record<NaturalStructureKind, Dimension>> = {
  'nether-fortress': 'nether', 'bastion-remnant': 'nether', 'ruined-nether-portal': 'nether', 'end-city': 'end',
}
const samplers = {
  overworld: (x: BlockAxis, z: BlockAxis) => {
    const { biome, surfaceY } = terrainColumnAt(SEED, x, z, DEFAULT_TERRAIN_LEVELS)
    return { biome, surfaceY, seaLevel: BlockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel) }
  },
  nether: (x: BlockAxis, z: BlockAxis) => netherStructureTerrainAt(SEED, x, z),
}

const plansOf = new Map<NaturalStructureKind, ReadonlyArray<NaturalStructurePlan>>()
/** The nearest structures of a kind. A candidate always lies around the middle of its region, so one chunk there names it. */
const structures = (kind: NaturalStructureKind): ReadonlyArray<NaturalStructurePlan> => {
  const known = plansOf.get(kind)
  if (known !== undefined) return known
  const { spacing } = NATURAL_STRUCTURE_GRID[kind]
  const found = new Map<string, NaturalStructurePlan>()
  for (const [regionX, regionZ] of rings(STRUCTURE_SEARCH_REGIONS)) {
    const middle = (region: number): ChunkAxis => ChunkAxis(Math.floor((region + 0.5) * spacing / CHUNK))
    const plans = Result.getOrThrow(naturalStructurePlansForChunk(
      SEED, DIMENSION_OF[kind] ?? 'overworld', chunkCoord(middle(regionX), middle(regionZ)), samplers,
    ))
    for (const plan of plans) if (plan.kind === kind) found.set(plan.id, plan)
    if (found.size >= PLANS_PER_KIND) break
  }
  const plans = [...found.values()].slice(0, PLANS_PER_KIND)
  plansOf.set(kind, plans)
  return plans
}

const chestsOf = (plan: NaturalStructurePlan) => plan.markers.flatMap((marker) => marker.kind === 'loot-chest' ? [marker] : [])

/** Java Edition's structures that hold loot. */
const WITH_LOOT = new Set<NaturalStructureKind>([
  'ancient-city', 'buried-treasure', 'trial-chambers', 'woodland-mansion', 'desert-pyramid', 'igloo', 'jungle-pyramid', 'mineshaft',
  'ocean-ruin', 'pillager-outpost', 'shipwreck', 'stronghold', 'village', 'ruined-nether-portal', 'nether-fortress', 'bastion-remnant', 'end-city',
])
/**
 * Java Edition's inhabitants that belong to the building itself: placed with it, or from its spawners
 * (https://minecraft.wiki/w/Structure and the page of each structure).
 */
const INHABITANTS: Partial<Record<NaturalStructureKind, ReadonlyArray<string>>> = {
  village: ['villager'],
  'pillager-outpost': ['pillager'],
  'ocean-monument': ['guardian', 'elder_guardian'],
  'ocean-ruin': ['drowned'],
  'swamp-hut': ['witch'],
  'woodland-mansion': ['vindicator', 'evoker'],
  stronghold: ['silverfish'],
  mineshaft: ['cave_spider'],
  igloo: ['villager', 'zombie_villager'],
  'nether-fortress': ['blaze', 'wither_skeleton'],
  'bastion-remnant': ['piglin', 'piglin_brute'],
  'end-city': ['shulker'],
  'trial-chambers': ['breeze', 'husk', 'spider', 'zombie', 'bogged', 'skeleton', 'stray', 'cave_spider', 'silverfish', 'slime'],
}
/** Mobs of the world at large appear at least 24 blocks from the player; a few more may be walked before the first look. */
const OWN_MOB_DISTANCE = 20
/** Longer than the two rounds of a spawner. */
const SPAWN_WATCH_MS = 45_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Residents = {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec }>
  readonly villagers: ReadonlyArray<{ readonly id: string; readonly feetPosition: Vec }>
}

const KINDS = (Object.keys(NATURAL_STRUCTURE_GRID) as ReadonlyArray<NaturalStructureKind>)
  .filter((kind) => kind !== 'woodland-mansion-single-chunk')

for (const kind of KINDS) {
  const tag = { tag: '@catalog:t2/G-13' }
  const dimension = DIMENSION_OF[kind] ?? 'overworld'

  test(`t2/G-13 ${kind} is generated and can be found`, tag, () => {
    noPageOpened()
    expect(structures(kind).length, `within ${String(STRUCTURE_SEARCH_REGIONS)} regions of the origin`).toBeGreaterThan(0)
  })

  test(`t2/G-13 ${kind} is whole across chunk edges`, tag, () => {
    noPageOpened()
    const [plan] = structures(kind)
    test.skip(plan === undefined, 'not checked: no structure of this kind was found')
    const chunks = new Map<string, NaturalStructureChunk>()
    const wrong: Array<string> = []
    for (const { x, y, z, block } of plan!.blocks) {
      const [cx, cz] = [Math.floor(x / CHUNK), Math.floor(z / CHUNK)]
      const key = `${String(cx)},${String(cz)}`
      if (!chunks.has(key)) chunks.set(key, chunkAt(dimension, cx, cz))
      const found = chunks.get(key)!.blocks[blockIndex(x - cx * CHUNK, y, z - cz * CHUNK)]!
      if (found !== Number(block)) wrong.push(`${String(x)},${String(y)},${String(z)}: ${nameOf(found)} instead of ${nameOf(Number(block))}`)
    }
    expect(wrong.length, `${plan!.id} over ${String(chunks.size)} chunks, ${wrong.slice(0, 10).join('; ')}`).toBe(0)
  })

  test(`t2/G-13 ${kind} holds loot, which stays in the save`, tag, async ({ page }) => {
    const plans = structures(kind)
    test.skip(plans.length === 0, 'not checked: no structure of this kind was found')
    test.skip(!WITH_LOOT.has(kind) && plans.every((plan) => chestsOf(plan).length === 0), 'not checked: Java Edition puts no chest here')
    const plan = plans.find((candidate) => chestsOf(candidate).length > 0)
    expect(plan, `a chest in one of ${String(plans.length)} structures`).toBeDefined()
    const [chest] = chestsOf(plan!)
    const loot = rollStructureLootSlots(
      Result.getOrThrow(structureLootName(chest!.lootTable)),
      Result.getOrThrow(structureLootSeed(`${plan!.id}:${String(chest!.x)}:${String(chest!.y)}:${String(chest!.z)}`)),
    )
    expect(loot.filter((slot) => slot !== undefined && slot !== null).length, 'stacks of loot').toBeGreaterThan(0)

    const base = readFixture('F01')
    const { state } = savedWorld(base.records, base.sessionId)
    await openScene(page, 'F01', {
      state: {
        dimension,
        player: { feetPosition: { x: chest!.x + 0.5, y: chest!.y + 1, z: chest!.z + 0.5 }, yawRadians: 0, pitchRadians: 0 },
        vitals: state.vitals,
      } as Partial<SessionState>,
    })
    await waitForWorld(page)
    const id = String(containerIdAt(dimension, { x: chest!.x, y: chest!.y, z: chest!.z }))
    const contents = async () => (await readSave(page)).state.containerStorage.containers.find((container) => String(container.id) === id)?.slots
    await expect.poll(contents, { message: `chest ${id}`, timeout: 120_000 }).toBeDefined()
    const first = await contents()
    expect(first!.some((slot) => slot !== undefined && slot !== null), 'the chest is filled').toBe(true)
    await page.reload()
    await waitForWorld(page)
    expect(await contents()).toEqual(first)
  })

  test(`t2/G-13 ${kind} has its inhabitants`, tag, async ({ page }) => {
    const expected = INHABITANTS[kind]
    test.skip(expected === undefined, 'not checked: no mob belongs to this building in Java Edition')
    const plans = structures(kind)
    test.skip(plans.length === 0, 'not checked: no structure of this kind was found')
    const base = readFixture('F01')
    const { state } = savedWorld(base.records, base.sessionId)
    const seen = new Map<string, string>()
    let home: string | undefined
    for (const plan of plans) {
      const { minX, maxX, minY, minZ, maxZ } = plan.bounds
      const stand: Vec = plan.markers.find((marker) => marker.kind === 'spawner')
        ?? plan.markers.find((marker) => marker.kind === 'entity-spawn')
        ?? { x: Math.floor((minX + maxX) / 2), y: minY + 1, z: Math.floor((minZ + maxZ) / 2) }
      await openScene(page, 'F01', {
        state: {
          dimension,
          player: { feetPosition: { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }, yawRadians: 0, pitchRadians: 0 },
          vitals: state.vitals,
        } as Partial<SessionState>,
      })
      await waitForWorld(page)
      const known = new Set<string>()
      const deadline = Date.now() + SPAWN_WATCH_MS
      while (home === undefined && Date.now() < deadline) {
        const { entities, villagers } = await callQa<Residents>(page, 'gameplay.snapshot')
        for (const { id, kind: mob, feetPosition: at } of [...villagers.map((villager) => ({ ...villager, kind: 'villager' })), ...entities]) {
          if (known.has(`${mob} ${id}`)) continue
          known.add(`${mob} ${id}`)
          const distance = Math.hypot(at.x - stand.x, at.y - stand.y, at.z - stand.z)
          seen.set(mob, `${mob} ${distance.toFixed(0)} blocks away`)
          if (expected!.includes(mob) && distance <= OWN_MOB_DISTANCE) home = mob
        }
        await page.waitForTimeout(250)
      }
      if (home !== undefined) break
    }
    expect(home, `one of ${expected!.join(', ')} in ${String(plans.length)} structures; seen ${[...seen.values()].join(', ') || 'nothing'}`).toBeDefined()
  })
}
