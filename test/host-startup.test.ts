import { emptySessionFields } from './fixtures/u9-session'
import { BlockAxis, BlockId, blockIdOf, blockPosition, blockTypeOfId, chunkCoordOfBlock, VANILLA_CRAFTING_RECIPES, WorldWriteBatchSchema, type RecipeTable } from '@nerima-games/mc-kernel'
import { blockIndex, generatedChunkSource, NoiseSeed, SEA_LEVEL, surfaceHeightAt } from '@nerima-games/mc-worldgen'
import { createDroppedItemLifetimeTracker } from '../apps/web/dropped-item-lifetime'
import { Context, Deferred, Effect, Option, Ref, Result, Schema } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { CONTAINER_STORAGE_SNAPSHOT_VERSION, containerIdAt, CropSnapshotSchema, EntitySerial, itemStack, WorldSpawnSnapshotSchema, emptyBrewingState, makeWorldSpawnService } from '@nerima-games/mc-sim'
import { DroppedItemOwnerSnapshotSchema, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, emptyStatusEffectState, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { restoreWitherRuntime, snapshotWitherRuntime } from '@nerima-games/mc-server/shared'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, loadSession, type SessionHead, type SessionState } from '../apps/web/session-persistence'
import { savedArchive } from './helpers/chunk-archive'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { describe, expect, it, vi } from 'vitest'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { decodeHostDimensionIds, streamInitialHostChunks } from '../apps/web/entrypoints/host-dimension'
import { initializeHostOwners, initializeHostWorld, restoreHostPassiveSpawn } from '../apps/web/entrypoints/host-world'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'

const DEFAULT_SEED = 20260728

// The origin column is water and dry land is two blocks away, which keeps the search short.
const OCEAN_ORIGIN_SEED = 7

const startWorld = async (
  loadedSession: Parameters<typeof initializeHostWorld>[0]['loadedSession'],
  worldSeed: number,
  serverSeed?: number,
  recipeTable: RecipeTable = VANILLA_CRAFTING_RECIPES,
) => {
  const failBoot = vi.fn()
  const initialized = await initializeHostWorld({
    loadedSession, initialDimension: 'overworld', worldSeed, serverSeed, recipeTable,
    runStorage: (() => Promise.resolve({ chunks: [] })) as Parameters<typeof initializeHostWorld>[0]['runStorage'],
    storageContext: {} as Parameters<typeof initializeHostWorld>[0]['storageContext'],
    droppedItemLifetime: createDroppedItemLifetimeTracker(),
    droppedItemMetadata: new Map(),
    droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
    droppedItemMetadataFromBehaviour: () => ({}),
  }, failBoot)
  expect(failBoot).not.toHaveBeenCalled()
  if (initialized === undefined) throw new Error('the host world did not start')
  return initialized.world
}

const startingFeetPosition = async (...start: Parameters<typeof startWorld>) =>
  (await Effect.runPromise((await startWorld(...start)).player.pose)).feetPosition

const savedState = async (
  world: Effect.Success<ReturnType<typeof makeGeneratedWorld<MobBehaviour>>>,
  fields: Partial<Pick<SessionState, 'worldSpawn'>> & Pick<SessionState, 'seed'>,
): Promise<SessionState> => ({
  ...emptySessionFields, ...fields, dimension: 'overworld',
  player: await Effect.runPromise(world.player.pose),
  storage: await Effect.runPromise(world.inventory.storageSnapshot),
  containerStorage: await Effect.runPromise(world.inventory.containerStorageSnapshot),
  vitals: await Effect.runPromise(world.vitals.snapshot),
  time: { ticks: 0, dayLengthTicks: 24_000 }, weather: { weather: 'clear', remainingSecs: 120 },
  redstone: { levers: [], outputs: [] }, furnaces: [], portals: [],
  crops: await Effect.runPromise(Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] })),
  entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE, brewing: Result.getOrThrow(emptyBrewingState()),
  statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
})

const blockReader = async (feet: { readonly x: number; readonly y: number; readonly z: number }, seed: number) => {
  const x = Math.floor(feet.x)
  const z = Math.floor(feet.z)
  const coord = chunkCoordOfBlock(blockPosition(BlockAxis(x), BlockAxis(0), BlockAxis(z)))
  const chunk = await Effect.runPromise(generatedChunkSource(NoiseSeed(seed))(coord))
  return (offset: number) => Result.getOrThrow(blockTypeOfId(BlockId(
    chunk.blocks[blockIndex(x - coord.cx * 16, Math.floor(feet.y) + offset, z - coord.cz * 16)] ?? 0)))
}

describe('host startup', () => {
  it('gives the world the recipes of the session', async () => {
    const recipeTable = VANILLA_CRAFTING_RECIPES.slice(0, 1)
    const world = await startWorld(Option.none(), OCEAN_ORIGIN_SEED, undefined, recipeTable)
    expect(await Effect.runPromise(world.inventory.recipes)).toEqual(recipeTable)
  })

  it('disables the initial passive spawn for a loaded session', async () => {
    const passiveInitialSpawnPending = Effect.runSync(Ref.make(true))
    await Effect.runPromise(restoreHostPassiveSpawn({ passiveInitialSpawnPending }, true))
    expect(Effect.runSync(Ref.get(passiveInitialSpawnPending))).toBe(false)
  })

  it('keeps the initial passive spawn for a new session', async () => {
    const passiveInitialSpawnPending = Effect.runSync(Ref.make(true))
    await Effect.runPromise(restoreHostPassiveSpawn({ passiveInitialSpawnPending }, false))
    expect(Effect.runSync(Ref.get(passiveInitialSpawnPending))).toBe(true)
  })
  it.each([
    ['unknown', { version: 1, kind: 'unknown' }],
    ['known', { version: 1, kind: 'known', dimension: 'overworld', position: { x: 123, y: 75, z: -45 } }],
  ])('restores a loaded world spawn as %s', async (_name, encodedSpawn) => {
    const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const worldSpawn = Schema.decodeUnknownSync(WorldSpawnSnapshotSchema)(encodedSpawn)
    const loadedSessionState = await savedState(generatedWorld, { seed: 1, worldSpawn })
    const failBoot = vi.fn()
    const host = await initializeHostOwners({ generatedWorld, perfDebug: true, loadedSessionState, isMultiplayer: false, containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
      initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'loaded-spawn-test',
      getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot })
    const onServer = await initializeHostOwners({ generatedWorld, perfDebug: false, loadedSessionState, serverSeed: 1, isMultiplayer: true, containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
      initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'server-spawn-test',
      getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot })
    expect(onServer?.initialSpawnPose.feetPosition).toEqual((await Effect.runPromise(generatedWorld.player.pose)).feetPosition)
    expect(host).toBeDefined()
    if (host === undefined) return
    expect(await Effect.runPromise(host.worldSpawn.snapshot)).toEqual(worldSpawn)
    expect(host.initialSpawnPose.feetPosition).toEqual(worldSpawn.kind === 'known'
      ? worldSpawn.position
      : (await Effect.runPromise(generatedWorld.player.pose)).feetPosition)
    expect(await Effect.runPromise(Effect.result(host.getCompassSpawn()))).toEqual(await Effect.runPromise(Effect.result(host.worldSpawn.getWorldSpawn())))
    if (onServer === undefined) return
    expect(await Effect.runPromise(onServer.worldSpawn.snapshot)).toEqual(worldSpawn)
    const serverSpawn = await Effect.runPromise(makeWorldSpawnService())
    await Effect.runPromise(serverSpawn.recordGeneratedSpawn({ dimension: 'overworld', position: onServer.initialSpawnPose.feetPosition }))
    expect(await Effect.runPromise(onServer.getCompassSpawn())).toEqual(await Effect.runPromise(serverSpawn.getWorldSpawn()))
    expect(failBoot).not.toHaveBeenCalled()
  })
  it('spawns a new world on dry land, away from the ocean at the origin', async () => {
    const feet = await startingFeetPosition(Option.none(), OCEAN_ORIGIN_SEED)
    const blockAt = await blockReader(feet, OCEAN_ORIGIN_SEED)
    expect(feet.y).toBeGreaterThan(SEA_LEVEL)
    expect(blockAt(-1)).not.toBe('water')
    expect([blockAt(0), blockAt(1)]).not.toContain('water')
    expect({ x: feet.x, z: feet.z }).not.toEqual({ x: 0.5, z: 0.5 })
  })
  it('starts at the origin column on a server, where the server places players', async () => {
    const feet = await startingFeetPosition(Option.none(), OCEAN_ORIGIN_SEED, OCEAN_ORIGIN_SEED)
    expect({ x: feet.x, z: feet.z }).toEqual({ x: 0.5, z: 0.5 })
  })
  it('leaves container contents to the server during multiplayer block writes', async () => {
    const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const host = await initializeHostOwners({ generatedWorld, perfDebug: false, loadedSessionState: undefined, isMultiplayer: true,
      containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
      initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'server-container-test',
      getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot: vi.fn() })
    expect(host).toBeDefined()
    if (host === undefined) throw new Error('host did not start')
    const at = blockPosition(BlockAxis(1), BlockAxis(100), BlockAxis(1))
    const id = containerIdAt('overworld', at)
    await Effect.runPromise(host.world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id, kind: 'chest', slots: [
        { ...Result.getOrThrow(itemStack('apple', 2)), durability: null }, ...Array.from({ length: 26 }, () => null),
      ] }],
    }))
    await Effect.runPromise(generatedWorld.worldgenChunkStore.load(chunkCoordOfBlock(at)))
    await Effect.runPromise(generatedWorld.worldgenChunkStore.setBlock(at, Option.getOrThrow(blockIdOf('chest'))))
    const { coordinator, port } = host.hostWorldWrite
    const batch = await Effect.runPromise(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: coordinator.worldId, expectedWorldRevision: Effect.runSync(coordinator.revision), dimension: 'overworld',
      expectedDimensionRevision: Effect.runSync(coordinator.dimensionRevision('overworld')),
      edits: [{ position: at, block: Option.getOrThrow(blockIdOf('air')) }],
    }))
    await Effect.runPromise(port.applyBatch(batch))
    expect((await Effect.runPromise(host.world.inventory.containerStorageSnapshot)).containers).toHaveLength(1)
    expect((await Effect.runPromise(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))).state.items).toEqual([])
  })
  it('drops single-player container contents with the block write', async () => {
    const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const host = await initializeHostOwners({ generatedWorld, perfDebug: false, loadedSessionState: undefined, isMultiplayer: false,
      containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
      initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'single-player-container-test',
      getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot: vi.fn() })
    expect(host).toBeDefined()
    if (host === undefined) throw new Error('host did not start')
    const at = blockPosition(BlockAxis(1), BlockAxis(100), BlockAxis(1))
    const id = containerIdAt('overworld', at)
    await Effect.runPromise(host.world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id, kind: 'chest', slots: [
        { ...Result.getOrThrow(itemStack('apple', 2)), durability: null }, ...Array.from({ length: 26 }, () => null),
      ] }],
    }))
    await Effect.runPromise(generatedWorld.worldgenChunkStore.load(chunkCoordOfBlock(at)))
    await Effect.runPromise(generatedWorld.worldgenChunkStore.setBlock(at, Option.getOrThrow(blockIdOf('chest'))))
    const { coordinator, port } = host.hostWorldWrite
    const batch = await Effect.runPromise(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: coordinator.worldId, expectedWorldRevision: Effect.runSync(coordinator.revision), dimension: 'overworld',
      expectedDimensionRevision: Effect.runSync(coordinator.dimensionRevision('overworld')),
      edits: [{ position: at, block: Option.getOrThrow(blockIdOf('air')) }],
    }))
    await Effect.runPromise(port.applyBatch(batch))
    expect((await Effect.runPromise(host.world.inventory.containerStorageSnapshot)).containers).toHaveLength(0)
    const items = (await Effect.runPromise(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))).state.items
    expect(items.map(({ behaviour }) => [behaviour.item, behaviour.count])).toEqual([['apple', 2]])
  })
  it('keeps the origin column as the start of a saved world', async () => {
    const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const head: SessionHead = {
      sessionId: 'saved', revision: 'r1', metadata: { name: 'Saved', mode: 'survival', difficulty: 'normal' }, chunks: [],
      state: await savedState(generatedWorld, { seed: DEFAULT_SEED }),
    }
    expect(await startingFeetPosition(Option.some(head), DEFAULT_SEED))
      .toEqual({ x: 0.5, y: surfaceHeightAt(NoiseSeed(DEFAULT_SEED), BlockAxis(0), BlockAxis(0)) + 1, z: 0.5 })
  })
  it('records the selected generated spawn when starting a new world', async () => {
    const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const failBoot = vi.fn()
    const host = await initializeHostOwners({ generatedWorld, perfDebug: true, loadedSessionState: undefined, isMultiplayer: false, containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
      initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'spawn-test',
      getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot })
    expect(host).toBeDefined()
    if (host === undefined) return
    expect(await Effect.runPromise(host.worldSpawn.snapshot)).toEqual({ version: 1, kind: 'known',
      dimension: host.initialSpawnDimension, position: host.initialSpawnPose.feetPosition })
    expect(failBoot).not.toHaveBeenCalled()
  })
  it('runs deferred input at the next frame boundary', async () => {
    const { frameBoundary, deferToFrameBoundary } = createHostFrameBoundary()
    const events: Array<string> = []
    deferToFrameBoundary(() => { events.push('input') })
    expect(events).toEqual([])
    await Effect.runPromise(frameBoundary.frame(Effect.sync(() => { events.push('frame') })))
    expect(events).toEqual(['input', 'frame'])
  })

  it('stops startup and reports an initial streaming failure', async () => {
    const failure = new Error('initial stream failed')
    const failBoot = vi.fn()
    expect(await streamInitialHostChunks(() => Effect.fail(failure), failBoot, () => {}, async () => {})).toBe(false)
    expect(failBoot).toHaveBeenCalledExactlyOnceWith('initial chunk streaming failed', failure)
  })

  it('reports and yields until all initial columns are resident', async () => {
    const progress: number[] = []
    let loaded = 0
    const yields: number[] = []
    const stream = () => Effect.sync(() => {
      loaded = Math.min(loaded + 4, 9)
      return { done: loaded, total: 9 }
    })
    expect(await streamInitialHostChunks(stream, vi.fn(), (done) => progress.push(done), async () => { yields.push(loaded) })).toBe(true)
    expect(progress).toEqual([4, 8, 9])
    expect(yields).toEqual([4, 8])
  })

  it('fails instead of looping if initial streaming stalls', async () => {
    const failBoot = vi.fn()
    const stream = () => Effect.succeed({ done: 4, total: 9 })
    expect(await streamInitialHostChunks(stream, failBoot, () => {}, async () => {})).toBe(false)
    expect(failBoot).toHaveBeenCalledOnce()
  })

  it('decodes each host dimension before world writes', async () => {
    const failBoot = vi.fn()
    expect(await decodeHostDimensionIds(failBoot)).toEqual({ overworld: 'overworld', nether: 'nether', end: 'end' })
    expect(failBoot).not.toHaveBeenCalled()
  })
})

describe('host save startup wiring', () => {
  it('waits for the frame lock and publishes the latest state', async () => {
    const generated = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const state: SessionState = {
      ...emptySessionFields,
      seed: 1,
      dimension: 'overworld',
      player: await Effect.runPromise(generated.player.pose),
      storage: await Effect.runPromise(generated.inventory.storageSnapshot),
      containerStorage: await Effect.runPromise(generated.inventory.containerStorageSnapshot),
      vitals: await Effect.runPromise(generated.vitals.snapshot),
      time: { ticks: 0, dayLengthTicks: 24_000 },
      weather: { weather: 'clear', remainingSecs: 120 },
      redstone: { levers: [], outputs: [] },
      furnaces: [],
      portals: [],
      crops: await Effect.runPromise(Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] })),
      entities: EMPTY_ENTITY_ROSTERS,
      villagers: EMPTY_VILLAGER_STATE,
      brewing: Result.getOrThrow(emptyBrewingState()),
      statusEffects: emptyStatusEffectState(),
      end: EMPTY_END_STATE,
    }
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const storageContext = Context.make(StoragePort, storage)
    const { frameBoundary } = createHostFrameBoundary()
    const frameStarted = Effect.runSync(Deferred.make<void>())
    const resumeFrame = Effect.runSync(Deferred.make<void>())
    const saveState = createHostSaveState()
    saveState.dirtyGeneration.set(1)
    let enchantmentSeed = 3
    let storageFails = false
    const storageFailure = new Error('storage failed')
    const onFailure = vi.fn()
    const readOwned = vi.fn(() => Effect.succeed({
      dimension: state.dimension, player: state.player, storage: state.storage,
      vitals: state.vitals, entities: state.entities, crops: state.crops, maps: state.maps,
    }))
    const snapshot = vi.fn(() => ({
      seed: state.seed,
      owned: readOwned,
      containerStorage: Effect.succeed(state.containerStorage),
      time: Effect.succeed(state.time),
      worldSpawn: Effect.succeed(state.worldSpawn),
      weather: Effect.succeed(state.weather),
      levers: () => state.redstone.levers,
      redstoneOutputs: Effect.succeed(state.redstone.outputs),
      furnaces: () => state.furnaces,
      portals: () => state.portals,
      villagers: () => state.villagers.residents,
      trades: Effect.succeed(state.villagers.trades),
      brewing: Effect.succeed(state.brewing),
      statusEffects: () => Effect.succeed(state.statusEffects),
      wither: () => snapshotWitherRuntime(restoreWitherRuntime(undefined)),
      fishing: () => ({ result: 'idle', phase: 'idle', water: null }),
      vehicles: () => [],
      mountedVehicleId: () => undefined,
      end: () => state.end,
      enchantmentSeed: () => enchantmentSeed,
      statistics: Effect.succeed({ counters: {}, unlocked: [] }),
      endingSeen: () => false,
      customNames: new Map<string, string>(),
      deathDropDimension: () => undefined,
      respawn: () => null,
    }))
    const save = createHostSessionSave({
      onFailure,
      archive: savedArchive(),
      dimensionContexts: () => [],
      currentGeneration: saveState.dirtyGeneration.get,
      savedGeneration: saveState.savedGeneration,
      frameBoundary,
      snapshot,
      sessionId: 'startup-save',
      sessionMetadata: () => ({ name: 'Startup Save', mode: 'survival', difficulty: 'normal' }),
      baseRevision: undefined,
      loadedSession: false,
      journalStorage: () => { throw new Error('journal is not used') },
      journalPersistent: false,
      worldLockHeld: () => false,
      journalEnabled: () => false,
      finishFrame: () => {},
      superseded: () => false,
      quit: { progress: () => {}, saving: () => false },
      storageContext,
      runStorage: (effect) => storageFails ? Promise.reject(storageFailure) : Effect.runPromise(effect),
    })
    const frame = Effect.runPromise(frameBoundary.frame(Effect.gen(function* () {
      yield* Deferred.succeed(frameStarted, undefined)
      yield* Deferred.await(resumeFrame)
      enchantmentSeed = 7
      saveState.dirtyGeneration.set(2)
    })))
    await Effect.runPromise(Deferred.await(frameStarted))
    const saveResult = save.requestSave()
    try {
      await vi.waitFor(() => { expect(snapshot).toHaveBeenCalled() })
      expect(readOwned).not.toHaveBeenCalled()
    } finally {
      Effect.runSync(Deferred.succeed(resumeFrame, undefined))
    }
    await frame
    await saveResult
    const loaded = Option.getOrThrow(await Effect.runPromise(Effect.provide(loadSession('startup-save'), storageContext)))
    expect(loaded.state.workstations?.enchantmentSeed).toBe(7)
    expect(saveState.savedGeneration.get()).toBe(2)
    storageFails = true
    saveState.dirtyGeneration.set(3)
    await expect(save.requestSave()).rejects.toBe(storageFailure)
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(storageFailure)
    expect(saveState.savedGeneration.get()).toBe(2)
  })
})
