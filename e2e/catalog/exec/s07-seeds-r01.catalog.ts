import { expect } from '@playwright/test'
import { Result } from 'effect'
import { tsImport } from 'tsx/esm/api'

import { test } from '../cases/measured'

/**
 * Catalog case t4/R-01: 1,000 seeds x 8 items.
 *
 * Six items (spawn safety, generation errors, biome count, structure presence,
 * no dark chunk, generation time) run in Node for every seed, with the same
 * generator and spawn rule the host uses. FPS and save/reload are not measured,
 * and biome count, structure presence and generation time have no agreed
 * threshold, so the case can fail but reads not-run at best.
 */

const SEED_COUNT = 1_000
const SEEDS_PER_TEST = 100
/** The host's hardware stream radius (`configureHostWorldCanvas`). */
const STREAM_RADIUS = 2
const TAG = { tag: '@catalog:t4/R-01' }

const load = async () => ({
  kernel: await tsImport('@nerima-games/mc-kernel', import.meta.url) as typeof import('@nerima-games/mc-kernel'),
  worldgen: await tsImport('@nerima-games/mc-worldgen', import.meta.url) as typeof import('@nerima-games/mc-worldgen'),
})
type Modules = Awaited<ReturnType<typeof load>>

/** `makeGeneratedWorld` puts a new player at (0.5, surface(0, 0) + 1, 0.5). */
const spawnFeetY = ({ kernel, worldgen }: Modules, seed: number): number =>
  worldgen.surfaceHeightAt(worldgen.NoiseSeed(seed), kernel.BlockAxis(0), kernel.BlockAxis(0)) + 1

const inspectSeed = (modules: Modules, seed: number) => {
  const { kernel, worldgen } = modules
  const noise = worldgen.NoiseSeed(seed)
  const failures: string[] = []
  const biomes = new Set<string>()
  let structures = 0
  const started = performance.now()
  const chunks: Array<import('@nerima-games/mc-worldgen').Chunk> = []
  for (let cx = -STREAM_RADIUS; cx <= STREAM_RADIUS; cx += 1) {
    for (let cz = -STREAM_RADIUS; cz <= STREAM_RADIUS; cz += 1) {
      const coord = kernel.chunkCoord(kernel.ChunkAxis(cx), kernel.ChunkAxis(cz))
      chunks.push(Result.getOrThrow(worldgen.generateChunk(noise, coord)))
    }
  }
  const generationMs = performance.now() - started

  for (const chunk of chunks) {
    for (let lx = 0; lx < 16; lx += 1) {
      for (let lz = 0; lz < 16; lz += 1) biomes.add(String(worldgen.biomeAt(chunk, lx as never, lz as never)))
    }
    const plans = worldgen.naturalStructurePlansForChunk(noise, 'overworld', chunk.coord)
    if (Result.isFailure(plans)) failures.push(`structure plan failed at chunk ${String(chunk.coord.cx)},${String(chunk.coord.cz)}`)
    else structures += plans.success.length
    const light = Result.getOrThrow(worldgen.computeChunkLight(chunk))
    // The air cell on top of every column is open to the sky, so it must be lit.
    let unlit = 0
    for (let lx = 0; lx < 16; lx += 1) {
      for (let lz = 0; lz < 16; lz += 1) {
        let y = worldgen.CHUNK_HEIGHT - 1
        while (y >= 0 && (chunk.blocks[worldgen.blockIndex(lx, y, lz)] ?? 0) === 0) y -= 1
        if (y < worldgen.CHUNK_HEIGHT - 1 && worldgen.getLightAt(light.sky, worldgen.blockIndex(lx, y + 1, lz)) === 0) unlit += 1
      }
    }
    if (unlit > 0) failures.push(`${String(unlit)} unlit surface columns in chunk ${String(chunk.coord.cx)},${String(chunk.coord.cz)}`)
  }

  const origin = chunks.find((chunk) => chunk.coord.cx === 0 && chunk.coord.cz === 0)
  if (origin === undefined) throw new Error('chunk 0,0 was not generated')
  const feetY = spawnFeetY(modules, seed)
  const cell = (y: number) => {
    const id = kernel.BlockId(origin.blocks[worldgen.blockIndex(0, y, 0)] ?? 0)
    return {
      passable: Result.getOrThrow(kernel.capabilityOfBlockId(id, 'passable')),
      fluid: Result.getOrThrow(kernel.propertyOfBlockId(id, 'fluid')),
      name: String(Result.getOrThrow(kernel.blockTypeOfId(id))),
    }
  }
  const [ground, feet, head] = [cell(feetY - 1), cell(feetY), cell(feetY + 1)]
  for (const [where, block] of [['feet', feet], ['head', head]] as const) {
    if (!block.passable || block.fluid !== 'none') failures.push(`spawn ${where} is in ${block.name} at y ${String(feetY)}`)
  }
  if (ground.passable || ground.fluid !== 'none') failures.push(`spawn stands on ${ground.name} at y ${String(feetY - 1)}`)

  return { failures, biomes: biomes.size, structures, generationMs }
}

for (let first = 1; first <= SEED_COUNT; first += SEEDS_PER_TEST) {
  const last = first + SEEDS_PER_TEST - 1
  test(`R-01 generation, spawn and light, seeds ${String(first)}-${String(last)}`, TAG, async () => {
    const testInfo = test.info()
    testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
    const modules = await load()
    const failures: string[] = []
    const times: number[] = []
    let structures = 0
    const biomeCounts: number[] = []
    for (let seed = first; seed <= last; seed += 1) {
      try {
        const result = inspectSeed(modules, seed)
        failures.push(...result.failures.map((failure) => `seed ${String(seed)}: ${failure}`))
        times.push(result.generationMs)
        structures += result.structures
        biomeCounts.push(result.biomes)
      } catch (error) {
        failures.push(`seed ${String(seed)}: ${String(error)}`)
      }
    }
    times.sort((left, right) => left - right)
    // No threshold is agreed for biome count, structure presence or generation
    // time: they are recorded per batch, not judged per seed.
    await testInfo.attach('measures', {
      contentType: 'application/json',
      body: JSON.stringify({
        first,
        last,
        generationMsMedian: times[Math.floor(times.length / 2)],
        generationMsMax: times.at(-1),
        structures,
        biomesMin: Math.min(...biomeCounts),
        biomesMax: Math.max(...biomeCounts),
        failures,
      }),
    })
    expect(structures, 'no natural structure in any of these seeds').toBeGreaterThan(0)
    expect(failures.length, failures.slice(0, 20).join('\n')).toBe(0)
  })
}

// Both items need the app to open a world of a chosen seed. The host's new
// worlds always use one seed, and no UI or QA operation chooses another.
test('R-01 FPS and save/reload', TAG, () => {
  test.skip(true, 'not measured: no UI or QA operation opens a world of a chosen seed; biome count, structure presence and generation time also have no agreed threshold')
})
