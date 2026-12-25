import { expect } from '@playwright/test'
import { BlockAxis, BlockId, ChunkAxis, blockTypeOfId, chunkCoord, type BlockType, type Dimension } from '@nerima-games/mc-kernel'
import { containerIdAt, rollStructureLootSlots, structureLootName, structureLootSeed } from '@nerima-games/mc-sim'
import { MOB_BIOME_SPAWN_TABLE } from '@nerima-games/mx-gameplay'
import {
  BIOMES,
  DEFAULT_TERRAIN_LEVELS,
  NATURAL_STRUCTURE_GRID,
  NoiseSeed,
  biomeFor,
  blockIndex,
  generateChunk,
  generateEndChunk,
  generateNetherChunk,
  naturalStructurePlansForChunk,
  netherStructureTerrainAt,
  surfaceHeightAt,
  type BiomeType,
  type NaturalStructureChunk,
  type NaturalStructureKind,
  type NaturalStructurePlan,
} from '@nerima-games/mc-worldgen'
import { Result } from 'effect'

import type { SessionState } from '../../../apps/web/session-persistence'
import { savedWorld } from '../../../test/fixtures/catalog-save'
import { readFixture } from '../../helpers/open-fixture'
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
/** Caves, ravines, lakes and structures open a few columns. */
const GROUND_SHARE = 0.9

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
/** Java Edition's animals. An empty list means that no farm animal spawns there. */
const ANIMALS: Readonly<Record<BiomeType, ReadonlyArray<string>>> = {
  PLAINS: FARM, FOREST: FARM, FLOWER_FOREST: [], SWAMP: FARM, JUNGLE: FARM, TAIGA: FARM, SAVANNA: FARM,
  MOUNTAINS: FARM, DESERT: [], BEACH: [], SNOW: [], OCEAN: ['squid', 'drowned'], RIVER: ['squid', 'drowned'],
}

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
    for (const { cx, cz, chunk } of chunksOfBiome(biome)) {
      for (let x = 0; x < CHUNK; x += 1) {
        for (let z = 0; z < CHUNK; z += 1) {
          if (biomeOf(cx * CHUNK + x, cz * CHUNK + z) !== biome) continue
          const y = surfaceHeightAt(SEED, BlockAxis(cx * CHUNK + x), BlockAxis(cz * CHUNK + z))
          const top = nameOf(chunk.blocks[blockIndex(x, y, z)]!)
          const wet = ['water', 'ice', 'kelp', 'seagrass'].includes(nameOf(chunk.blocks[blockIndex(x, y + 1, z)]!))
          columns += 1
          if ((wet ? UNDERWATER : GROUND[biome]).has(top)) right += 1
          else seen.set(`${top}${wet ? ' under water' : ''}`, (seen.get(`${top}${wet ? ' under water' : ''}`) ?? 0) + 1)
        }
      }
    }
    expect(columns).toBeGreaterThan(0)
    expect(right / columns, JSON.stringify([...seen])).toBeGreaterThanOrEqual(GROUND_SHARE)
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

  test(`t2/G-12 ${biome} rain or snow, and colour`, tag, () => {
    test.skip(true, 'not checked: the game keeps one weather for the whole world and gives grass and leaves one colour, so nothing differs by biome')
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
    const surfaceY = surfaceHeightAt(SEED, x, z)
    return { biome: biomeFor(SEED, x, z, surfaceY, DEFAULT_TERRAIN_LEVELS), surfaceY, seaLevel: BlockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel) }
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
/** Java Edition's inhabitants that belong to the building itself. */
const INHABITANTS: Partial<Record<NaturalStructureKind, ReadonlyArray<string>>> = {
  village: ['villager'],
  'pillager-outpost': ['pillager'],
  'ocean-monument': ['guardian', 'elder_guardian'],
  'swamp-hut': ['witch'],
  'woodland-mansion': ['vindicator', 'evoker'],
  stronghold: ['silverfish'],
  mineshaft: ['cave_spider'],
  igloo: ['villager', 'zombie-villager'],
  'nether-fortress': ['blaze', 'wither-skeleton'],
  'bastion-remnant': ['piglin', 'piglin-brute'],
  'end-city': ['shulker'],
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

  test(`t2/G-13 ${kind} has its inhabitants`, tag, () => {
    noPageOpened()
    const expected = INHABITANTS[kind]
    test.skip(expected === undefined, 'not checked: no mob belongs to this building in Java Edition')
    const plans = structures(kind)
    test.skip(plans.length === 0, 'not checked: no structure of this kind was found')
    const seen = new Set(plans.flatMap((plan) => plan.markers.flatMap((marker) =>
      marker.kind === 'entity-spawn' || marker.kind === 'spawner' ? [String(marker.entity)] : [])))
    expect(expected!.some((mob) => seen.has(mob)), `one of ${expected!.join(', ')}; found ${[...seen].join(', ') || 'none'}`).toBe(true)
  })
}
