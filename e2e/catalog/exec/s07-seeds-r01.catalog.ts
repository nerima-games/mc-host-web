import { expect } from '@playwright/test'
import { Effect, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'

import { test } from '../cases/measured'
import { readSave } from './read-save'
import { openScene } from './save-fixture'
import { waitForWorld } from './sky-scene'

/**
 * Catalog case t4/R-01: 1,000 seeds x 8 items.
 *
 * Six items (spawn safety, generation errors, biome count, structure presence,
 * no dark chunk, generation time) run in Node for every seed, with the same
 * generator and spawn search the host uses for a new world. Save and reload run
 * in the browser for the first seeds only. FPS is not measured, and biome count,
 * structure presence and generation time have no agreed threshold, so the case
 * can fail but reads not-run at best.
 */

const SEED_COUNT = 1_000
const SEEDS_PER_TEST = 100
/** The host's hardware stream radius (`configureHostWorldCanvas`). */
const STREAM_RADIUS = 2
const TAG = { tag: '@catalog:t4/R-01' }

const load = async () => ({
  kernel: await tsImport('@nerima-games/mc-kernel', import.meta.url) as typeof import('@nerima-games/mc-kernel'),
  worldgen: await tsImport('@nerima-games/mc-worldgen', import.meta.url) as typeof import('@nerima-games/mc-worldgen'),
  gameplay: await tsImport('@nerima-games/mx-gameplay', import.meta.url) as typeof import('@nerima-games/mx-gameplay'),
})
type Modules = Awaited<ReturnType<typeof load>>

/** Where `locateNewWorldSpawn` in the host puts the player of a new world. */
const spawnFeet = ({ gameplay, worldgen }: Modules, seed: number) =>
  Effect.runPromise(Effect.gen(function* () {
    const world = yield* gameplay.makeGeneratedWorld({
      seed, chunkSource: worldgen.generatedChunkSource(worldgen.NoiseSeed(seed)), dimension: 'overworld',
    })
    return (yield* world.player.pose).feetPosition
  }))

const inspectSeed = async (modules: Modules, seed: number) => {
  const { kernel, worldgen } = modules
  const noise = worldgen.NoiseSeed(seed)
  const failures: string[] = []
  const biomes = new Set<string>()
  let structures = 0
  const spawn = await spawnFeet(modules, seed)
  const [spawnCx, spawnCz] = [Math.floor(spawn.x / 16), Math.floor(spawn.z / 16)]
  const started = performance.now()
  const chunks: Array<import('@nerima-games/mc-worldgen').Chunk> = []
  for (let cx = -STREAM_RADIUS; cx <= STREAM_RADIUS; cx += 1) {
    for (let cz = -STREAM_RADIUS; cz <= STREAM_RADIUS; cz += 1) {
      const coord = kernel.chunkCoord(kernel.ChunkAxis(spawnCx + cx), kernel.ChunkAxis(spawnCz + cz))
      chunks.push(Result.getOrThrow(worldgen.generateChunk(noise, coord)))
    }
  }
  const generationMs = performance.now() - started

  for (const chunk of chunks) {
    for (let lx = 0; lx < 16; lx += 1) {
      for (let lz = 0; lz < 16; lz += 1) biomes.add(String(worldgen.biomeAt(chunk, lx as never, lz as never)))
    }
    structures += (chunk as import('@nerima-games/mc-worldgen').NaturalStructureChunk).naturalStructureIds.length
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

  const origin = chunks.find((chunk) => chunk.coord.cx === spawnCx && chunk.coord.cz === spawnCz)
  if (origin === undefined) throw new Error('the spawn chunk was not generated')
  const feetY = Math.floor(spawn.y)
  const [localX, localZ] = [Math.floor(spawn.x) - spawnCx * 16, Math.floor(spawn.z) - spawnCz * 16]
  const cell = (y: number) => {
    const id = kernel.BlockId(origin.blocks[worldgen.blockIndex(localX, y, localZ)] ?? 0)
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
        const result = await inspectSeed(modules, seed)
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

const BROWSER_SEEDS = 10

for (let seed = 1; seed <= BROWSER_SEEDS; seed += 1) {
  test(`R-01 save and reload, seed ${String(seed)}`, TAG, async ({ page }) => {
    const { x, y, z } = await spawnFeet(await load(), seed)
    await openScene(page, 'F01', { state: { seed, player: { feetPosition: { x, y, z }, yawRadians: 0, pitchRadians: 0 } } })
    await waitForWorld(page)
    const before = await readSave(page)
    await page.reload()
    await waitForWorld(page)
    const after = await readSave(page)
    expect(after.state.seed).toBe(seed)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(after.state.player.feetPosition[axis], axis).toBeCloseTo(before.state.player.feetPosition[axis], 1)
    }
    expect(after.state.vitals.healthPoints).toBe(before.state.vitals.healthPoints)
  })
}

test('R-01 FPS, and save and reload of the other seeds', TAG, () => {
  test.skip(true, 'not measured: a hosted runner draws in software, so its frame rate says nothing about a player, and opening all 1,000 worlds would take hours; biome count, structure presence and generation time also have no agreed threshold')
})
