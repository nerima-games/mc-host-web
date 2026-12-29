import { BlockAxis, blockPosition } from '@nerima-games/mc-kernel'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { rollStructureLootSlots, structureLootName, structureLootSeed } from '@nerima-games/mc-sim'
import { ChunkCapacity, generatedChunkSource, generatedDimensionChunkSource, makeChunkStore, NoiseSeed, type ChunkSource, type ChunkStoreApi, type Dimension } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { makeSessionChunkSource, openSession, saveSession, sealSessionJournal } from '../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../apps/web/unload-journal'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { decodeMarkedChunk, fillNewContainer, makeStructureChunkLoader } from '../apps/web/structure-markers'
import { coordOf, sessionState } from './fixtures/session-state'

const SEED = 20260728
const STRONGHOLD_ID = 'stronghold:20260728:0:0'
const STRONGHOLD_CHUNK = coordOf(8, 12)

const streamedChunk = (source: ChunkSource) => Effect.gen(function* () {
  const store = yield* makeChunkStore(source, ChunkCapacity(1))
  yield* store.load(STRONGHOLD_CHUNK)
  const chunk = yield* store.snapshot(STRONGHOLD_CHUNK)
  if (chunk === undefined) throw new Error('the stronghold chunk is not resident')
  return chunk
})

describe('structure markers', () => {
  it('survive unloading, saving and reopening a chunk', async () => {
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const generated = await Effect.runPromise(streamedChunk(generatedChunkSource(NoiseSeed(SEED))))
    expect(generated).toMatchObject({
      naturalStructureIds: expect.arrayContaining([STRONGHOLD_ID]),
      naturalStructureMarkers: expect.arrayContaining([{
        kind: 'loot-chest', lootTable: 'stronghold', structureId: STRONGHOLD_ID, structureKind: 'stronghold', x: 135, y: 6, z: 200,
      }]),
    })

    const coordinator = createSessionSaveCoordinator({
      archive: createChunkArchive(),
      snapshotResidents: async () => [],
      currentGeneration: () => 0,
      snapshotState: async () => sessionState(SEED),
      publish: async ({ state, chunks }) => {
        await Effect.runPromise(saveSession({
          sessionId: 'markers', revision: 'r1', metadata: { name: 'Markers', mode: 'survival', difficulty: 'normal' }, state, chunks,
        }).pipe(Effect.provideService(StoragePort, storage)))
      },
    })
    coordinator.retainChunk({ dimension: 'overworld', chunk: generated })
    await coordinator.requestSave()

    const reopened = await Effect.runPromise(Effect.gen(function* () {
      const { head } = Option.getOrThrow(yield* openSession('markers'))
      const { source } = yield* makeSessionChunkSource(head, 'overworld', () => Effect.die('the saved chunk was not used'))
      return yield* streamedChunk(source)
    }).pipe(Effect.provideService(StoragePort, storage)))

    // The chunk format fills in the End feature fields an overworld chunk is generated without.
    expect(reopened).toEqual({ ...generated, endFeatureIds: [], endFeatureMarkers: [] })
  })
})

const CHEST = blockPosition(BlockAxis(135), BlockAxis(6), BlockAxis(200))
const CHEST_LOOT = rollStructureLootSlots(
  Result.getOrThrow(structureLootName('stronghold')),
  Result.getOrThrow(structureLootSeed(`${STRONGHOLD_ID}:135:6:200`)),
)

const chestWorld = async (options: { readonly saved?: boolean; readonly multiplayer?: boolean } = {}) => {
  const { inventory } = await Effect.runPromise(makeGeneratedWorld({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 }))
  const store = await Effect.runPromise(makeChunkStore(generatedChunkSource(NoiseSeed(SEED)), ChunkCapacity(1)))
  const events: string[] = []
  const saved = new Set<Dimension>(options.saved === true ? ['overworld'] : [])
  const loadChunk = makeStructureChunkLoader({
    inventory,
    hasSavedChunk: (dimension) => saved.has(dimension),
    isMultiplayer: () => options.multiplayer === true,
    markSessionDirty: () => { events.push('dirty') },
  })
  const context = (dimension: Dimension, chunkStore: Pick<ChunkStoreApi, 'load'> = store) => ({
    dimension,
    chunkStore: { load: (coord: typeof STRONGHOLD_CHUNK) => Effect.suspend(() => {
      events.push('load')
      return chunkStore.load(coord)
    }) },
  })
  const load = (dimension: Dimension = 'overworld') => Effect.runPromise(loadChunk(context(dimension), STRONGHOLD_CHUNK))
  const chest = () => Effect.runPromise(inventory.containerSnapshotAt('overworld', CHEST))
  return { inventory, store, events, saved, loadChunk, context, load, chest }
}

describe('stronghold chests', () => {
  it('are filled when their chunk is generated, after the session is marked dirty', async () => {
    const world = await chestWorld()

    await world.load()

    expect(CHEST_LOOT.some((slot) => slot !== null)).toBe(true)
    expect((await world.chest())?.slots).toEqual(CHEST_LOOT)
    expect(world.events).toEqual(['dirty', 'load'])
  })

  it('are not refilled once the chunk is saved', async () => {
    const world = await chestWorld()
    await world.load()
    const filled = await world.chest()
    if (filled === null) throw new Error('the chest was not filled')
    expect(await Effect.runPromise(world.inventory.drainContainer(filled.id))).toMatchObject({ _tag: 'Drained' })
    await Effect.runPromise(world.store.unload(STRONGHOLD_CHUNK))
    world.saved.add('overworld')

    await world.load()

    expect(await world.chest()).toBeNull()
  })

  it('restores a looted stronghold chest from the unload journal without refilling it', async () => {
    const world = await chestWorld()
    await world.load()
    const filled = await world.chest()
    if (filled === null) throw new Error('the chest was not filled')
    const slot = filled.slots.findIndex((item) => item !== null)
    expect(slot).toBeGreaterThanOrEqual(0)
    await Effect.runPromise(world.inventory.extractOneContainerItemAt('overworld', CHEST, slot))
    const containers = await Effect.runPromise(world.inventory.containerStorageSnapshot)
    expect((await world.chest())?.slots).not.toEqual(filled.slots)
    const input = { sessionId: 'markers', revision: 'journal', metadata: { name: 'Markers', mode: 'survival', difficulty: 'normal' } as const, state: { ...sessionState(SEED), containerStorage: containers }, chunks: [] }
    const values = new Map<string, string>()
    const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } } as Storage
    const sealed = Effect.runSync(sealSessionJournal(input))
    expect(writeUnloadJournal(() => local, 'markers', { version: 1, revision: 'journal', follows: [null], ...sealed })).toBe(true)
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(adoptUnloadJournal(() => local, 'markers', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('markers').pipe(Effect.provideService(StoragePort, storage))))
    const reopened = await chestWorld()
    await Effect.runPromise(reopened.inventory.restoreContainerStorage(opened.head.state.containerStorage))
    await reopened.load()
    expect((await reopened.chest())?.slots).toEqual((await world.chest())?.slots)
  })

  it('keep the contents a container already has', async () => {
    const world = await chestWorld()
    const slots = CHEST_LOOT.map(() => null)
    await Effect.runPromise(fillNewContainer(world.inventory, 'overworld', CHEST, slots))

    await world.load()

    expect((await world.chest())?.slots).toEqual(slots)
  })

  it.each([
    ['a saved chunk', { saved: true }, 'overworld'],
    ['a multiplayer world', { multiplayer: true }, 'overworld'],
  ] as const)('are left to the chunk load alone in %s', async (_case, options, dimension) => {
    const world = await chestWorld(options)
    const before = await Effect.runPromise(world.inventory.containerStorageSnapshot)

    await world.load(dimension)

    expect(await Effect.runPromise(world.inventory.containerStorageSnapshot)).toEqual(before)
    expect(world.events).toEqual(['load'])
  })

  it('ignore the bonus chest and refuse an unknown loot table', async () => {
    const world = await chestWorld()
    const before = await Effect.runPromise(world.inventory.containerStorageSnapshot)
    const chunk = await Effect.runPromise(world.store.load(STRONGHOLD_CHUNK))
    const { naturalStructureMarkers } = await Effect.runPromise(decodeMarkedChunk(chunk))
    const marked = (change: { readonly lootTable: string }) =>
      world.context('overworld', { load: () => Effect.succeed({
        ...chunk,
        naturalStructureMarkers: naturalStructureMarkers.map((marker) => ({ ...marker, ...change })),
      }) })

    await Effect.runPromise(world.loadChunk(marked({ lootTable: 'bonus-chest' }), STRONGHOLD_CHUNK))
    const unknown = await Effect.runPromise(Effect.result(
      world.loadChunk(marked({ lootTable: 'unknown' }), STRONGHOLD_CHUNK),
    ))

    expect(Result.isFailure(unknown)).toBe(true)
    expect(await Effect.runPromise(world.inventory.containerStorageSnapshot)).toEqual(before)
  })

  it.each([
    ['desert temple', 'overworld', 'desert-pyramid', [[-603, 74, 2424], [-603, 74, 2428], [-599, 74, 2424], [-599, 74, 2428]]],
    ['ocean monument', 'overworld', 'ocean-monument', [[-2353, 44, 4320]]],
    ['woodland mansion', 'overworld', 'woodland-mansion', [[670, 87, 3767]]],
    ['shipwreck', 'overworld', 'shipwreck', [[144, 58, 1367], [152, 58, 1367]]],
    ['Nether fortress', 'nether', 'nether-fortress', [[80, 49, 160]]],
  ] as const)('of a %s are filled from its own loot table', async (_name, dimension, table, chests) => {
    const world = await chestWorld()
    const store = await Effect.runPromise(makeChunkStore(
      generatedDimensionChunkSource(NoiseSeed(SEED), dimension), ChunkCapacity(1),
    ))
    const contents = []

    for (const [x, y, z] of chests) {
      const coord = coordOf(Math.floor(x / 16), Math.floor(z / 16))
      const { naturalStructureMarkers } = await Effect.runPromise(decodeMarkedChunk(await Effect.runPromise(store.load(coord))))
      const marker = naturalStructureMarkers.find((entry) => entry.kind === 'loot-chest' && entry.x === x && entry.y === y && entry.z === z)
      expect(marker?.lootTable).toBe(table)
      await Effect.runPromise(world.loadChunk(world.context(dimension, store), coord))
      const chest = await Effect.runPromise(world.inventory.containerSnapshotAt(
        dimension, blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
      ))
      contents.push(chest?.slots.filter((slot) => slot !== null).length ?? 0)
    }

    expect(contents.every((filled) => filled > 0), String(contents)).toBe(true)
  })

  it('are saved with their chunk when it loads while a save is being captured', async () => {
    const world = await chestWorld()
    let generation = 0
    const loadChunk = makeStructureChunkLoader({
      inventory: world.inventory,
      hasSavedChunk: () => false,
      isMultiplayer: () => false,
      markSessionDirty: () => { generation += 1 },
    })
    const published: Array<{ readonly containers: number; readonly chunks: number }> = []
    let loaded = false
    const coordinator = createSessionSaveCoordinator({
      archive: createChunkArchive(),
      currentGeneration: () => generation,
      snapshotState: () => Effect.runPromise(world.inventory.containerStorageSnapshot),
      // The frame that streams the chunk runs after the state was captured.
      snapshotResidents: async () => {
        if (!loaded) {
          loaded = true
          await Effect.runPromise(loadChunk(world.context('overworld'), STRONGHOLD_CHUNK))
        }
        const chunk = await Effect.runPromise(world.store.snapshot(STRONGHOLD_CHUNK))
        return chunk === undefined ? [] : [{ dimension: 'overworld' as const, chunk }]
      },
      publish: async ({ state, chunks }) => {
        published.push({ containers: state.containers.length, chunks: chunks.length })
      },
    })

    await coordinator.requestSave()

    expect(published).toEqual([{ containers: 1, chunks: 1 }])
  })
})
