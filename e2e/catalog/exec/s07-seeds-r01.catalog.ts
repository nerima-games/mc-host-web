import { expect, test, type Page } from '@playwright/test'
import { Effect, Layer, Option, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'

import { clearDatabase } from '../../helpers/database'
import { callQa } from '../../helpers/qa'

/**
 * Catalog case t4/R-01: 1,000 seeds x 8 items.
 *
 * Six items (spawn safety, generation errors, biome count, structure presence,
 * no dark chunk, generation time) run in Node for every seed, with the same
 * generator and spawn rule the host uses. FPS and save/reload need the browser
 * and run for `S07_BROWSER_SEEDS` seeds. Biome count, structure presence and
 * generation time have no agreed threshold, so they are recorded and the case
 * reads not-run at best: it can fail, never pass.
 */

const SEED_COUNT = 1_000
const SEEDS_PER_TEST = 100
/** The host's hardware stream radius (`configureHostWorldCanvas`). */
const STREAM_RADIUS = 2
/** The host's software-renderer floor (`e2e/performance-budget.e2e.ts`). */
const MINIMUM_FPS = 8
const BROWSER_SEEDS = Number(process.env['S07_BROWSER_SEEDS'] ?? '10')
const TAG = { tag: '@catalog:t4/R-01' }

if (!Number.isInteger(BROWSER_SEEDS) || BROWSER_SEEDS < 1 || BROWSER_SEEDS > SEED_COUNT) {
  throw new Error(`S07_BROWSER_SEEDS must be an integer in 1..${String(SEED_COUNT)}`)
}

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
  const source = worldgen.generatedChunkSource(noise)
  const failures: string[] = []
  const biomes = new Set<string>()
  let structures = 0
  const started = performance.now()
  const chunks: Array<ReturnType<typeof Effect.runSync<import('@nerima-games/mc-worldgen').Chunk, unknown>>> = []
  for (let cx = -STREAM_RADIUS; cx <= STREAM_RADIUS; cx += 1) {
    for (let cz = -STREAM_RADIUS; cz <= STREAM_RADIUS; cz += 1) {
      const coord = kernel.chunkCoord(kernel.ChunkAxis(cx), kernel.ChunkAxis(cz))
      chunks.push(Effect.runSync(source(coord)))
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
    if (!light.sky.some((level) => level > 0)) failures.push(`dark chunk ${String(chunk.coord.cx)},${String(chunk.coord.cz)}`)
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
  test(`R-01 generation, spawn and light, seeds ${String(first)}-${String(last)}`, TAG, async ({}, testInfo) => {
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
    expect(biomeCounts.every((count) => count >= 1)).toBe(true)
    expect(structures, 'no natural structure in any of these seeds').toBeGreaterThan(0)
    expect(failures.length, failures.slice(0, 20).join('\n')).toBe(0)
  })
}

type Persistence = typeof import('../../../apps/web/session-persistence.ts')

/** The records the host's own `saveSession` writes for a new survival world of `seed`. */
const savedWorld = async (modules: Modules, seed: number) => {
  const save = await tsImport('@nerima-games/mc-save', import.meta.url) as typeof import('@nerima-games/mc-save')
  const sim = await tsImport('@nerima-games/mc-sim', import.meta.url) as typeof import('@nerima-games/mc-sim')
  const gameplay = await tsImport('@nerima-games/mx-gameplay', import.meta.url) as typeof import('@nerima-games/mx-gameplay')
  const persistence = await tsImport('../../../apps/web/session-persistence.ts', import.meta.url) as Persistence
  const { emptySessionFields } = await tsImport('../../../test/fixtures/u9-session.ts', import.meta.url) as typeof import('../../../test/fixtures/u9-session.ts')

  const entries = new Map<string, import('@nerima-games/mc-save').SaveEnvelope>()
  const storage: import('@nerima-games/mc-save').StorageService = {
    get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
    put: (key, envelope) => Effect.sync(() => { entries.set(key, envelope) }),
    remove: (key) => Effect.sync(() => { entries.delete(key) }),
    commitBatch: (mutations) => Effect.sync(() => {
      for (const mutation of mutations) {
        if (mutation._tag === 'Put') entries.set(mutation.key, mutation.envelope)
        else entries.delete(mutation.key)
      }
    }),
    readBatch: (keys) => Effect.sync(() => keys.map((key) => Option.fromNullishOr(entries.get(key)))),
    keys: Effect.sync(() => [...entries.keys()].map(save.SaveKey)),
  }
  const sessionId = `s07-seed-${String(seed)}`
  Effect.runSync(persistence.saveSession({
    sessionId,
    revision: 's07-r1',
    metadata: { name: sessionId, mode: 'survival' },
    chunks: [],
    state: {
      ...emptySessionFields,
      seed,
      dimension: 'overworld',
      player: { feetPosition: { x: 0.5, y: spawnFeetY(modules, seed), z: 0.5 }, yawRadians: 0, pitchRadians: 0 },
      storage: sim.storageFromInventory({ slots: Array.from({ length: sim.INVENTORY_SLOT_COUNT }, () => undefined) }),
      containerStorage: { version: 3, containers: [] },
      vitals: gameplay.SPAWN_PLAYER_VITALS,
      time: { ticks: 1_000, dayLengthTicks: 24_000 },
      weather: { weather: 'clear', remainingSecs: 600 },
      redstone: { levers: [] },
      furnaces: [],
      portals: [],
      crops: { crops: [] } as never,
      entities: persistence.EMPTY_ENTITY_ROSTERS,
      villagers: persistence.EMPTY_VILLAGER_STATE,
      brewing: Result.getOrThrow(sim.emptyBrewingState()),
      statusEffects: gameplay.emptyStatusEffectState(),
      end: persistence.EMPTY_END_STATE,
    },
  }).pipe(Effect.provide(Layer.succeed(save.StoragePort, storage))))
  return { sessionId, records: [...entries].map(([key, envelope], seq) => ({ key, seq, envelope })) }
}

/** The IndexedDB layout of mc-save's adapter, as in `e2e/helpers/open-fixture.ts`. */
const writeRecords = async (page: Page, databaseName: string, records: ReadonlyArray<unknown>): Promise<void> => {
  await page.evaluate(({ name, rows }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 2)
    open.addEventListener('upgradeneeded', () => {
      const store = open.result.createObjectStore('saves', { keyPath: 'key' })
      store.createIndex('by-insertion', 'seq')
    }, { once: true })
    open.addEventListener('error', () => reject(open.error), { once: true })
    open.addEventListener('success', () => {
      const transaction = open.result.transaction('saves', 'readwrite')
      for (const row of rows) transaction.objectStore('saves').put(row)
      transaction.addEventListener('complete', () => {
        open.result.close()
        resolve()
      }, { once: true })
      transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
    }, { once: true })
  }), { name: databaseName, rows: records })
}

test('R-01 FPS and save/reload in the browser', TAG, async ({ browser }, testInfo) => {
  test.setTimeout(BROWSER_SEEDS * 60_000 + 60_000)
  const modules = await load()
  const { STORAGE_NAMESPACE } = await tsImport('../../../apps/web/storage-namespace.ts', import.meta.url) as typeof import('../../../apps/web/storage-namespace.ts')
  const failures: string[] = []
  const frameRates: number[] = []
  let qaStateChanges = 0
  for (let index = 0; index < BROWSER_SEEDS; index += 1) {
    const seed = 1 + Math.floor((index * SEED_COUNT) / BROWSER_SEEDS)
    const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL })
    try {
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      const world = await savedWorld(modules, seed)
      await clearDatabase(page)
      await writeRecords(page, STORAGE_NAMESPACE, world.records)
      const url = `/?${new URLSearchParams({ session: world.sessionId }).toString()}`
      const booted = async () => {
        await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames')), { timeout: 30_000 }).toBeGreaterThan(0)
        await expect(page.locator('canvas[data-world-seed]')).toHaveAttribute('data-world-seed', String(seed))
      }
      await page.goto(url)
      await booted()
      const frames = async () => Number(await page.locator('body').getAttribute('data-frames'))
      const before = await frames()
      const startedAt = Date.now()
      await page.waitForTimeout(5_000)
      const fps = ((await frames()) - before) / ((Date.now() - startedAt) / 1000)
      frameRates.push(fps)
      if (fps < MINIMUM_FPS) failures.push(`seed ${String(seed)}: ${fps.toFixed(1)} FPS`)

      await callQa(page, 'persistence.flush')
      qaStateChanges += 1
      await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
      const saved = await callQa(page, 'gameplay.snapshot') as { pose: { feetPosition: { x: number; y: number; z: number } } }
      await page.reload()
      await booted()
      const restored = await callQa(page, 'gameplay.snapshot') as typeof saved
      const drift = Math.hypot(
        restored.pose.feetPosition.x - saved.pose.feetPosition.x,
        restored.pose.feetPosition.z - saved.pose.feetPosition.z,
      )
      if (drift > 0.5) failures.push(`seed ${String(seed)}: position moved ${drift.toFixed(2)} blocks over reload`)
      failures.push(...errors.map((error) => `seed ${String(seed)}: ${error}`))
    } catch (error) {
      failures.push(`seed ${String(seed)}: ${String(error).split('\n')[0] ?? ''}`)
    } finally {
      await context.close()
    }
  }
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaStateChanges) })
  await testInfo.attach('browser-measures', {
    contentType: 'application/json',
    body: JSON.stringify({ seeds: BROWSER_SEEDS, fpsMin: Math.min(...frameRates), failures }),
  })
  expect(failures.length, failures.slice(0, 20).join('\n')).toBe(0)
  test.skip(true, `browser items ran for ${String(BROWSER_SEEDS)} of ${String(SEED_COUNT)} seeds; biome count, structure presence and generation time have no agreed threshold`)
})
