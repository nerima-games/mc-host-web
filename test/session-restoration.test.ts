import { emptySessionFields } from './fixtures/u9-session'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result, Schema } from 'effect'
import { SaveDecodeError, SaveKey, StorageError } from '@nerima-games/mc-save'

import {
  ChunkAxis,
  BlockId,
  BlockAxis,
  blockPosition,
  chunkCoord,
  CHUNK_SIZE_XZ,
  EntityHealthPoints,
  EntityKind,
  NonNegativeTickCount,
  position,
  PositionAxis,
  WorldIdSchema,
} from '@nerima-games/mc-kernel'
import {
  BrewingStateSchema,
  CropSnapshotSchema,
  emptyBrewingState,
  EntitySerial,
  INVENTORY_SLOT_COUNT,
  itemStack,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  storageFromInventory,
} from '@nerima-games/mc-sim'
import {
  ChunkCapacity,
  CHUNK_VOLUME,
  generatedChunkSource,
  generatedDimensionChunkSource,
  makeChunkStore,
  NoiseSeed,
  type ChunkSource,
  type ChunkWithBlockStates,
} from '@nerima-games/mc-worldgen'
import {
  EYE_LEVEL_OFFSET,
  ExperienceOrbVitalsOwnerSnapshotSchema,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
  GameplayVillagerTradeSnapshotSchema,
  gameplayOwnerRegistrations,
  emptyVillagerTradeState,
  emptyStatusEffectState,
  hostileMobSnapshot,
  mintEntityId,
  makeGameplayFrameState,
  snapshotStatusEffects,
  SPAWN_PLAYER_VITALS,
  type DroppedItemBehaviour,
  type GameplayOwnerInitialState,
  type MobEntity,
  type MobRoster,
} from '@nerima-games/mx-gameplay'

import {
  gameplayOwnerInitialState,
  makeSessionChunkSourceFor,
  restoreInitialWorld,
  restoreLoadedSessionServices,
  sessionLoadErrorMessage,
  sessionLoadErrorOf,
  sessionOpenFailureMessage,
  type GeneratedOwnerState,
} from '../apps/web/session-restoration'
import { locateNewWorldSpawn, selectInitialSpawnPose } from '../apps/web/entrypoints/host-world'
import { createDroppedItemLifetimeTracker } from '../apps/web/dropped-item-lifetime'
import { droppedItemComponentsOf } from '../apps/web/dropped-item-metadata'
import { initializeSessionWorld } from '../apps/web/session-world'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import {
  SessionCorruptError,
  SessionIncompatibleError,
  normalizePersistedEntityRosters,
  type PersistedEntityRoster,
  type PersistedEntityRosters,
  type SessionOpenError,
  type SessionState,
} from '../apps/web/session-persistence'
import { mendingBook, STORED_MENDING } from './fixtures/enchanted-book'
import { savedArchive } from './helpers/chunk-archive'
import { makeHostWorldWrite } from '../apps/web/world-write-port'

const chunk = (cx: number, cz: number, marker: number): ChunkWithBlockStates => ({
  coord: chunkCoord(ChunkAxis(cx), ChunkAxis(cz)),
  blocks: new Uint16Array(CHUNK_VOLUME).fill(marker),
  blockStates: new Uint32Array(CHUNK_VOLUME),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS'),
})

describe('session open failure messages', () => {
  const failures: ReadonlyArray<readonly [SessionOpenError, string, string]> = [
    [
      new SessionIncompatibleError({
        reason: 'future-version',
        key: SaveKey('mc-compose/session/w/head'),
        storedVersion: 19,
        currentVersion: 18,
      }),
      'future-version-session',
      'This world was saved by a newer version and cannot be opened.',
    ],
    [
      new SessionIncompatibleError({
        reason: 'unsupported-version',
        key: SaveKey('mc-compose/session/w/head'),
        storedVersion: 16,
        currentVersion: 18,
      }),
      'unsupported-version-session',
      'This world was saved by an older version that can no longer be opened.',
    ],
    [
      new SessionCorruptError({
        sessionId: 'w',
        liveFailure: new SaveDecodeError({ format: 'f', version: 18, reason: 'checksum mismatch' }),
        checkpoint: 'absent',
      }),
      'corrupt-session',
      'This world could not be read, and no earlier save of it could be opened.',
    ],
    [
      new StorageError({ operation: 'get', key: 'mc-compose/session/w/head' }),
      'session-storage-failure',
      'Saved worlds could not be read from browser storage.',
    ],
  ]

  it('gives each open failure its own message and title query value', () => {
    for (const [error, loadError, message] of failures) {
      expect(sessionOpenFailureMessage(error)).toBe(message)
      expect(sessionLoadErrorOf(error)).toBe(loadError)
      expect(sessionLoadErrorMessage(loadError)).toEqual(Option.some(message))
    }
  })

  it('shows nothing for a query value it did not produce', () => {
    expect(sessionLoadErrorMessage(null)).toEqual(Option.none())
    expect(sessionLoadErrorMessage('missing-session')).toEqual(Option.none())
    expect(sessionLoadErrorMessage('toString')).toEqual(Option.none())
  })
})

describe('session restoration', () => {
  it('uses persisted chunks for the selected dimension and generated chunks otherwise', async () => {
    const persisted = chunk(-1, 2, 7)
    const generatedCalls: Array<{ cx: number; cz: number }> = []
    const generatedSource: ChunkSource = (coord) => Effect.sync(() => {
      generatedCalls.push({ cx: coord.cx, cz: coord.cz })
      return chunk(coord.cx, coord.cz, 3)
    })
    const source = makeSessionChunkSourceFor(
      'overworld',
      savedArchive({ dimension: 'overworld', chunk: persisted }).restore,
      generatedSource,
    )

    const restored = await Effect.runPromise(source(chunkCoord(ChunkAxis(-1), ChunkAxis(2))))
    const generated = await Effect.runPromise(source(chunkCoord(ChunkAxis(4), ChunkAxis(-3))))

    expect(restored).toEqual(persisted)
    expect(restored).not.toBe(persisted)
    expect(generated.blocks[0]).toBe(3)
    expect(generatedCalls).toEqual([{ cx: 4, cz: -3 }])
  })

  it('builds a new world from its generated source and restores each dimension roster', async () => {
    const calls: Array<string> = []
    const initialized = await initializeSessionWorld({
      loadedSession: Option.none(),
      initialDimension: 'overworld',
      worldSeed: 42,
      loadSavedChunks: async () => { throw new Error('new worlds do not load session chunks') },
      locateNewWorldSpawn,
      makeWorld: async ({ seed, dimension, chunkSource }) => {
        calls.push(`world:${String(seed)}:${dimension}`)
        return { chunkSource }
      },
      restoreEntities: (_world, roster) => {
        calls.push(`restore:${String(roster.entities.length)}`)
      },
      snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
      droppedItemLifetime: createDroppedItemLifetimeTracker(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      droppedItemMetadataFromBehaviour: () => ({}),
    })

    assert.isTrue(Result.isSuccess(initialized))
    const world = Result.getOrThrow(initialized)
    const generated = await Effect.runPromise(world.chunkSourceFor('nether')(chunkCoord(ChunkAxis(2), ChunkAxis(-1))))
    const coord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
    const original = await Effect.runPromise(generatedChunkSource(NoiseSeed(42))(coord))
    const expectedEnd = await Effect.runPromise(generatedDimensionChunkSource(NoiseSeed(42), 'end')(coord))
    const expectedNether = await Effect.runPromise(generatedDimensionChunkSource(NoiseSeed(42), 'nether')(coord))
    expect(await Effect.runPromise(world.chunkSourceFor('overworld')(coord))).toEqual(original)
    expect(await Effect.runPromise(world.chunkSourceFor('nether')(coord))).toEqual(expectedNether)
    expect(expectedNether.blocks).not.toEqual(original.blocks)
    expect(await Effect.runPromise(world.chunkSourceFor('end')(coord))).toEqual(expectedEnd)
    expect(expectedEnd.blocks).not.toEqual(original.blocks)

    expect(world.activeSeed).toBe(42)
    expect(generated.coord).toEqual(chunkCoord(ChunkAxis(2), ChunkAxis(-1)))
    expect(calls).toEqual(['world:42:overworld', 'restore:0', 'restore:0', 'restore:0'])
    expect(world.entities).toEqual({ entities: [], nextSerial: EntitySerial(0) })
    expect(world.snapshotEntityRosters({ entities: [], nextSerial: EntitySerial(0) })).toEqual({
      overworld: { entities: [], nextSerial: 0 },
      nether: { entities: [], nextSerial: 0 },
      end: { entities: [], nextSerial: 0 },
    })
  })

  describe('server seed', () => {
    type LoadedSession = Parameters<typeof initializeSessionWorld>[0]['loadedSession']
    const head = (seed: number) => ({ state: { seed, entities: {} } })
    const initializeWith = (
      loadedSeed: number | undefined,
      serverSeed: number | undefined,
      loadSavedChunks: () => Promise<void>,
    ) => initializeSessionWorld({
      loadedSession: (loadedSeed === undefined ? Option.none() : Option.some(head(loadedSeed))) as LoadedSession,
      initialDimension: 'overworld',
      worldSeed: 42,
      serverSeed,
      loadSavedChunks,
      locateNewWorldSpawn,
      makeWorld: async () => ({}),
      restoreEntities: () => {},
      snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
      droppedItemLifetime: createDroppedItemLifetimeTracker(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      droppedItemMetadataFromBehaviour: () => ({}),
    })

    it('uses the server seed, skips saved chunks and suspends saving when it differs from the saved seed', async () => {
      let loads = 0
      const world = Result.getOrThrow(await initializeWith(7, 99, async () => { loads += 1 }))
      expect(world.activeSeed).toBe(99)
      expect(world.savingSuspended).toBe(true)
      expect(world.restored).toBe(false)
      expect(loads).toBe(0)
    })

    it('keeps loading and saving when the server seed equals the saved seed', async () => {
      let loads = 0
      const world = Result.getOrThrow(await initializeWith(7, 7, async () => { loads += 1 }))
      expect(world.activeSeed).toBe(7)
      expect(world.savingSuspended).toBe(false)
      expect(loads).toBe(1)
    })

    it('keeps loading and saving the saved seed without a server', async () => {
      let loads = 0
      const world = Result.getOrThrow(await initializeWith(7, undefined, async () => { loads += 1 }))
      expect(world.activeSeed).toBe(7)
      expect(world.savingSuspended).toBe(false)
      expect(loads).toBe(1)
    })

    it('generates the Nether as the multiplayer server does, with the overworld generator', async () => {
      const world = Result.getOrThrow(await initializeWith(undefined, 99, async () => {}))
      const coord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
      expect(await Effect.runPromise(world.chunkSourceFor('nether')(coord)))
        .toEqual(await Effect.runPromise(generatedChunkSource(NoiseSeed(99))(coord)))
    })

    it('uses the server seed for a new world without suspending saving', async () => {
      const world = Result.getOrThrow(await initializeWith(undefined, 99, async () => { throw new Error('new worlds do not load session chunks') }))
      expect(world.activeSeed).toBe(99)
      expect(world.savingSuspended).toBe(false)
    })
  })

  it('reads saved chunks into the archive and serves them from it', async () => {
    const saved = chunk(3, -2, 7)
    const world = Result.getOrThrow(await initializeSessionWorld({
      loadedSession: Option.some({ state: { seed: 7, entities: {} } }) as Parameters<typeof initializeSessionWorld>[0]['loadedSession'],
      initialDimension: 'overworld',
      worldSeed: 42,
      loadSavedChunks: async (_session, accept) => { accept({ dimension: 'nether', chunk: saved }) },
      locateNewWorldSpawn,
      makeWorld: async () => ({}),
      restoreEntities: () => {},
      snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
      droppedItemLifetime: createDroppedItemLifetimeTracker(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      droppedItemMetadataFromBehaviour: () => ({}),
    }))

    expect(world.restored).toBe(true)
    expect(await Effect.runPromise(world.chunkSourceFor('nether')(saved.coord))).toEqual(saved)
    expect(world.archive.capture().map((entry) => entry.unsaved)).toEqual([false])
  })

  it.each(['end', 'overworld', 'nether'] as const)('reloads a retained edited %s chunk before saving instead of regenerating it', async (dimension) => {
    const initialized = Result.getOrThrow(await initializeSessionWorld({
      loadedSession: Option.none(),
      initialDimension: dimension,
      worldSeed: 42,
      loadSavedChunks: async () => { throw new Error('new worlds do not load session chunks') },
      locateNewWorldSpawn,
      makeWorld: async () => ({}),
      restoreEntities: () => {},
      snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
      droppedItemLifetime: createDroppedItemLifetimeTracker(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      droppedItemMetadataFromBehaviour: () => ({}),
    }))
    const store = await Effect.runPromise(makeChunkStore(initialized.chunkSourceFor(dimension), ChunkCapacity(4)))
    const coord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
    const portal = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const above = blockPosition(BlockAxis(0), BlockAxis(65), BlockAxis(0))
    await Effect.runPromise(store.load(coord))
    await Effect.runPromise(store.setBlock(portal, BlockId(89)))
    await Effect.runPromise(store.setBlock(above, BlockId(0)))
    const saved = await Effect.runPromise(store.snapshot(coord))
    assert.isDefined(saved)
    const coordinator = createSessionSaveCoordinator({
      archive: initialized.archive,
      snapshotResidents: async () => [],
      currentGeneration: () => 0,
      snapshotState: async () => ({}),
      publish: async () => {},
    })
    coordinator.retainChunk({ dimension, chunk: saved })
    await Effect.runPromise(store.unload(coord))
    await Effect.runPromise(store.load(coord))
    expect(await Effect.runPromise(store.getBlock(portal))).toMatchObject({ _tag: 'Block', block: 89 })
    expect(await Effect.runPromise(store.getBlock(above))).toMatchObject({ _tag: 'Block', block: 0 })
    expect(await Effect.runPromise(initialized.chunkSourceFor(dimension === 'end' ? 'overworld' : 'end')(coord))).not.toEqual(saved)
  })

  // The player, storage, vitals and entities start in the owners
  // (`gameplayOwnerInitialState`), so only the local containers are restored.
  it('restores only the loaded container storage and leaves new survival worlds untouched', async () => {
    const state = { seed: 81 }
    const calls: Array<string> = []
    const actions = {
      restoreContainerStorage: async (value: typeof state) => {
        expect(value).toBe(state)
        calls.push('containers')
      },
      addCreativeStartingItems: async () => { calls.push('creative-items') },
    }

    await restoreInitialWorld(state, false, actions)
    expect(calls).toEqual(['containers'])

    calls.length = 0
    await restoreInitialWorld(undefined, false, actions)
    expect(calls).toEqual([])
  })

  it('adds creative starting items only for a new creative world', async () => {
    const calls: Array<string> = []
    const actions = {
      restoreContainerStorage: async () => { calls.push('containers') },
      addCreativeStartingItems: async () => { calls.push('creative-items') },
    }

    await restoreInitialWorld(undefined, true, actions)

    expect(calls).toEqual(['creative-items'])
  })

  it('restores services in order and stops after the first failed restore', async () => {
    const state = { seed: 12 }
    const calls: Array<string> = []
    const actions = {
      restoreTime: async () => { calls.push('time') },
      restoreWeather: async () => {
        calls.push('weather')
        throw new Error('weather restore failed')
      },
      restoreStatusEffects: async () => { calls.push('status-effects') },
      restoreEnderDragon: async () => { calls.push('ender-dragon') },
    }

    await restoreLoadedSessionServices(undefined, actions)
    expect(calls).toEqual([])

    await expect(restoreLoadedSessionServices(state, actions)).rejects.toThrow('weather restore failed')
    expect(calls).toEqual(['time', 'weather'])
  })

  it('restores every loaded service in its existing order', async () => {
    const state = { seed: 12 }
    const calls: Array<string> = []
    const actions = {
      restoreTime: async () => { calls.push('time') },
      restoreWeather: async () => { calls.push('weather') },
      restoreStatusEffects: async () => { calls.push('status-effects') },
      restoreEnderDragon: async () => { calls.push('ender-dragon') },
    }

    await restoreLoadedSessionServices(state, actions)

    expect(calls).toEqual([
      'time',
      'weather',
      'status-effects',
      'ender-dragon',
    ])
  })
})

// One coordinator seeded exactly as main.ts seeds it.
const coordinatorFor = (initial: GameplayOwnerInitialState) =>
  Effect.gen(function* () {
    const owners = yield* Effect.fromResult(gameplayOwnerRegistrations(initial))
    const chunkStore = yield* makeChunkStore(generatedChunkSource(NoiseSeed(1)), ChunkCapacity(4))
    const hostWorldWrite = yield* makeHostWorldWrite({
      world: yield* Schema.decodeEffect(WorldIdSchema)('session-restoration-test'),
      owners,
      chunkStores: { forDimension: () => chunkStore },
    })
    return hostWorldWrite.coordinator
  })

const emptyStorage = () => storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, () => undefined) })

const generatedOwnerState: GeneratedOwnerState = {
  pose: { feetPosition: position(PositionAxis(0.5), PositionAxis(71), PositionAxis(0.5)), yawRadians: 0, pitchRadians: 0 },
  dimension: 'overworld',
  storage: emptyStorage(),
  vitals: SPAWN_PLAYER_VITALS,
}

const zombie = (serial: number): MobEntity => ({
  id: mintEntityId(EntityKind('zombie'), serial),
  kind: EntityKind('zombie'),
  feetPosition: position(PositionAxis(2), PositionAxis(65), PositionAxis(3)),
  healthPoints: EntityHealthPoints(20),
  behaviour: hostileMobSnapshot(undefined),
})

describe('owner initial state', () => {
  it('uses the fixed eye position only for new perf worlds', () => {
    const generated = generatedOwnerState.pose
    expect(selectInitialSpawnPose(generated, true, false)).toEqual({ feetPosition: { x: 8, y: 48 - EYE_LEVEL_OFFSET, z: 32 }, yawRadians: 0, pitchRadians: -0.16 })
    expect(selectInitialSpawnPose(generated, false, false)).toEqual(generated)
    expect(selectInitialSpawnPose(generated, true, true)).toEqual(generated)
  })
  it.effect('seeds every owner with the loaded session, including the player pose and dimension', () =>
    Effect.gen(function* () {
      const loaded: Pick<SessionState, 'dimension' | 'player' | 'storage' | 'vitals' | 'villagers' | 'brewing' | 'statusEffects' | 'crops' | 'maps'> = {
        maps: emptySessionFields.maps,
        dimension: 'nether',
        player: { feetPosition: { x: 3.5, y: 70, z: -4.5 }, yawRadians: 0.5, pitchRadians: -0.25 },
        storage: storageFromInventory({
          slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) =>
            index === 0 ? Result.getOrThrow(itemStack('stone', 12)) : undefined),
        }),
        vitals: { ...SPAWN_PLAYER_VITALS, healthPoints: EntityHealthPoints(7) },
        villagers: { residents: [], trades: emptyVillagerTradeState() },
        brewing: Result.getOrThrow(emptyBrewingState()),
        statusEffects: { effects: [{ type: 'speed', remainingSecs: 30, pulseClockSecs: 0, amplifier: 0 }] },
        crops: yield* Schema.decodeUnknownEffect(CropSnapshotSchema)({
          crops: [{ dimension: 'nether', position: { x: 1, y: 65, z: 2 }, crop: 'nether_wart_crop', growthSecs: 120 }],
        }),
      }
      const entities: MobRoster = {
        entities: [{ ...zombie(0), dimension: 'nether' }],
        nextSerial: EntitySerial(1),
      }

      const initial = yield* Effect.fromResult(gameplayOwnerInitialState(loaded, generatedOwnerState, entities))
      const coordinator = yield* coordinatorFor(initial)

      const player = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(player.state.pose).toEqual({
        feetPosition: { dimension: 'nether', x: 3.5, y: 70, z: -4.5 },
        yawRadians: 0.5,
        pitchRadians: -0.25,
      })
      expect((yield* coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state)
        .toEqual(loaded.storage)
      expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals)
        .toEqual(loaded.vitals)
      const owned = (yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
      expect(owned.entities.map(({ id, dimension }) => ({ id, dimension })))
        .toEqual([{ id: zombie(0).id, dimension: 'nether' }])
      expect(owned.nextSerial).toBe(1)
      expect((yield* coordinator.snapshot(GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GameplayVillagerTradeSnapshotSchema)).state)
        .toEqual(loaded.villagers.trades)
      expect((yield* coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingStateSchema)).state).toEqual(loaded.brewing)
      expect(yield* snapshotStatusEffects(yield* makeGameplayFrameState, {
        coordinator,
        playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
        playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      })).toEqual(loaded.statusEffects)
      expect(initial.droppedItems).toEqual({ items: [] })
      expect(initial.crops).toEqual(loaded.crops)
    }))

  it.effect('starts the saved dropped items in their own owner, free to fall', () =>
    Effect.gen(function* () {
      const apple: MobEntity = {
        id: mintEntityId(EntityKind('dropped_item'), 1),
        kind: EntityKind('dropped_item'),
        feetPosition: position(PositionAxis(1), PositionAxis(65), PositionAxis(1)),
        healthPoints: EntityHealthPoints(1),
        behaviour: { _tag: 'DroppedItem', item: 'apple', count: 2, durability: null, customName: 'Snack' },
        dimension: 'nether',
      }
      const initial = yield* Effect.fromResult(gameplayOwnerInitialState(undefined, generatedOwnerState, {
        entities: [{ ...zombie(0), dimension: 'overworld' }, apple],
        nextSerial: EntitySerial(2),
      }))

      expect(initial.entities?.entities.map(({ id }) => id)).toEqual([zombie(0).id])
      expect(initial.entities?.nextSerial).toBe(2)
      expect(initial.droppedItems).toEqual({
        items: [{
          id: apple.id,
          feetPosition: apple.feetPosition,
          velocity: { x: 0, y: 0, z: 0 },
          dimension: 'nether',
          behaviour: apple.behaviour,
        }],
      })
    }))

  it.effect('seeds a new session with the generated spawn rather than the registrations\' origin', () =>
    Effect.gen(function* () {
      const initial = yield* Effect.fromResult(
        gameplayOwnerInitialState(undefined, generatedOwnerState, { entities: [], nextSerial: EntitySerial(0) }),
      )
      const coordinator = yield* coordinatorFor(initial)

      expect('crops' in initial).toBe(false)

      const player = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(player.state.pose).toEqual({
        feetPosition: { dimension: 'overworld', x: 0.5, y: 71, z: 0.5 },
        yawRadians: 0,
        pitchRadians: 0,
      })
    }))

  it('returns the decode failure for a saved pose that is not a finite position', () => {
    const initial = gameplayOwnerInitialState(
      {
        maps: emptySessionFields.maps,
        dimension: 'overworld',
        player: { feetPosition: { x: Number.NaN, y: 70, z: 0 }, yawRadians: 0, pitchRadians: 0 },
        storage: emptyStorage(),
        vitals: SPAWN_PLAYER_VITALS,
        villagers: { residents: [], trades: emptyVillagerTradeState() },
        brewing: Result.getOrThrow(emptyBrewingState()),
        statusEffects: emptyStatusEffectState(),
        crops: { crops: [] },
      },
      generatedOwnerState,
      { entities: [], nextSerial: EntitySerial(0) },
    )

    assert.isTrue(Result.isFailure(initial))
    if (Result.isFailure(initial)) expect(initial.failure._tag).toBe('SchemaError')
  })

  it.effect('returns the typed crop registration failure for an invalid saved crop', () =>
    Effect.gen(function* () {
      const valid = yield* Schema.decodeUnknownEffect(CropSnapshotSchema)({
        crops: [{ dimension: 'overworld', position: { x: 1, y: 65, z: 2 }, crop: 'potato_crop', growthSecs: 120 }],
      })
      const initial = yield* Effect.fromResult(gameplayOwnerInitialState({
        maps: emptySessionFields.maps,
        dimension: 'overworld',
        player: generatedOwnerState.pose,
        storage: emptyStorage(),
        vitals: SPAWN_PLAYER_VITALS,
        villagers: { residents: [], trades: emptyVillagerTradeState() },
        brewing: Result.getOrThrow(emptyBrewingState()),
        statusEffects: emptyStatusEffectState(),
        crops: { crops: valid.crops.map((crop) => ({ ...crop, growthSecs: -1 })) },
      }, generatedOwnerState, { entities: [], nextSerial: EntitySerial(0) }))
      const registered = gameplayOwnerRegistrations(initial)
      assert.isTrue(Result.isFailure(registered))
      if (Result.isFailure(registered)) {
        expect(registered.failure).toMatchObject({
          _tag: 'InvalidGameplayOwnerRegistration',
          ownerId: GAMEPLAY_CROPS_OWNER_ID,
          error: { _tag: 'SchemaError' },
        })
      }
    }))
})

describe('saved entity rosters and the entities owner', () => {
  // Stands in for the generated world's entity manager: it returns the typed
  // entity each saved one describes, as a restore followed by a snapshot does.
  const fakeWorld = (typed: ReadonlyArray<MobEntity>) => {
    // Ids may repeat across dimensions in a saved session, so the position tells them apart.
    const keyOf = (entity: Pick<MobEntity, 'id' | 'kind' | 'feetPosition'>) =>
      `${entity.id}|${entity.kind}|${String(entity.feetPosition.x)},${String(entity.feetPosition.y)},${String(entity.feetPosition.z)}`
    const byKey = new Map(typed.map((entity) => [keyOf(entity), entity]))
    let current: PersistedEntityRoster = { entities: [], nextSerial: 0 }
    return {
      restoreEntities: (_world: unknown, roster: PersistedEntityRoster) => { current = roster },
      snapshotEntities: (): MobRoster => ({
        entities: current.entities.flatMap((entity) => {
          const found = byKey.get(`${entity.id}|${entity.kind}|${String(entity.feetPosition.x)},${String(entity.feetPosition.y)},${String(entity.feetPosition.z)}`)
          return found === undefined ? [] : [found]
        }),
        nextSerial: EntitySerial(current.nextSerial),
      }),
    }
  }

  const drop: DroppedItemBehaviour & { readonly elapsedSecs: number } = {
    _tag: 'DroppedItem',
    item: 'apple',
    count: 2,
    durability: null,
    enchantments: [],
    elapsedSecs: 12,
  }
  const droppedApple: MobEntity = {
    id: mintEntityId(EntityKind('dropped_item'), 1),
    kind: EntityKind('dropped_item'),
    feetPosition: position(PositionAxis(1), PositionAxis(65), PositionAxis(1)),
    healthPoints: EntityHealthPoints(1),
    behaviour: drop,
  }
  const netherZombie: MobEntity = { ...zombie(0), feetPosition: position(PositionAxis(-8), PositionAxis(40), PositionAxis(5)) }
  const savedWith = (dropped: MobEntity): PersistedEntityRosters => ({
    overworld: { entities: [zombie(0), dropped], nextSerial: 2 },
    // Before the shared owner every dimension minted its own serials, so the
    // nether zombie reuses the overworld zombie's id.
    nether: { entities: [netherZombie], nextSerial: 1 },
    end: { entities: [], nextSerial: 0 },
  })

  const initialize = (dropped: MobEntity = droppedApple) => {
    const fake = fakeWorld([zombie(0), dropped, netherZombie])
    const lifetime = createDroppedItemLifetimeTracker()
    const metadata = new Map()
    return Effect.promise(async () => ({
      lifetime,
      metadata,
      initialized: await initializeSessionWorld({
        loadedSession: Option.some({ state: { seed: 7, entities: savedWith(dropped) } }),
        initialDimension: 'overworld',
        worldSeed: 42,
        loadSavedChunks: async () => {},
        locateNewWorldSpawn,
        makeWorld: async () => ({}),
        restoreEntities: fake.restoreEntities,
        snapshotEntities: fake.snapshotEntities,
        droppedItemLifetime: lifetime,
        droppedItemMetadata: metadata,
        droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
        droppedItemMetadataFromBehaviour: () => ({ customName: 'kept' }),
      }),
    }))
  }

  it.effect('merges every dimension into one roster and renumbers a cross-dimension duplicate id', () =>
    Effect.gen(function* () {
      const { initialized, lifetime, metadata } = yield* initialize()
      const world = yield* Effect.fromResult(initialized)

      // The repair mints from the highest saved serial (2), skipping saved ids.
      const renumbered = mintEntityId(EntityKind('zombie'), 2)
      expect(world.entities.entities.map(({ id, dimension }) => ({ id, dimension }))).toEqual([
        { id: zombie(0).id, dimension: 'overworld' },
        { id: droppedApple.id, dimension: 'overworld' },
        { id: renumbered, dimension: 'nether' },
      ])
      expect(world.entities.nextSerial).toBe(3)
      // The owner gets the behaviour without the host's lifetime field, which
      // the lifetime tracker and metadata keep under the final id.
      expect(world.entities.entities[1]?.behaviour).toEqual({
        _tag: 'DroppedItem', item: 'apple', count: 2, durability: null, enchantments: [],
      })
      expect(world.entities.entities[0]?.behaviour).toEqual(hostileMobSnapshot(undefined))
      expect(lifetime.elapsed('overworld', droppedApple.id)).toBe(12)
      expect(metadata.get(`overworld:${droppedApple.id}`)).toEqual({ customName: 'kept' })
    }))

  it.effect('keeps the item components of a loaded drop in the entities owner and the next save', () =>
    Effect.gen(function* () {
      const book: DroppedItemBehaviour = {
        _tag: 'DroppedItem',
        item: 'enchanted_book',
        count: 1,
        durability: null,
        enchantments: [],
        ...droppedItemComponentsOf(mendingBook()),
      }
      const { initialized } = yield* initialize({ ...droppedApple, behaviour: book })
      const world = yield* Effect.fromResult(initialized)
      expect(world.entities.entities[1]?.behaviour).toEqual(book)

      const coordinator = yield* coordinatorFor({ entities: world.entities })
      const owned = (yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
      expect(world.snapshotEntityRosters(owned).overworld.entities[1]?.behaviour)
        .toHaveProperty('itemComponents.storedEnchantments', STORED_MENDING)
    }))

  it.effect('keeps a squid\'s time out of water through the owner and a saved roster', () =>
    Effect.gen(function* () {
      const squid = {
        ...droppedApple,
        id: mintEntityId(EntityKind('squid'), 1),
        kind: EntityKind('squid'),
        behaviour: { _tag: 'EcosystemMob' as const, attackCooldownTicks: 0, motionPhase: 0, provoked: false,
          hasHeadProtection: false, burningTicks: NonNegativeTickCount(0), squidDryTicks: 123 },
      }
      const { initialized } = yield* initialize(squid)
      const world = yield* Effect.fromResult(initialized)
      const coordinator = yield* coordinatorFor({ entities: world.entities })
      const owned = (yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
      const saved = world.snapshotEntityRosters(owned)
      const loaded = normalizePersistedEntityRosters(JSON.parse(JSON.stringify(saved)))
      expect(loaded.overworld.entities.find(({ id }) => id === squid.id)?.behaviour).toMatchObject({ squidDryTicks: 123 })
    }))

  it.effect('seeds the entities owner and saves it back per dimension in the unchanged format', () =>
    Effect.gen(function* () {
      const { initialized } = yield* initialize()
      const world = yield* Effect.fromResult(initialized)
      const coordinator = yield* coordinatorFor({ entities: world.entities })
      const owned = (yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state

      const rosters = world.snapshotEntityRosters(owned)

      const persisted = (entity: MobEntity) => ({
        id: entity.id,
        kind: entity.kind,
        feetPosition: entity.feetPosition,
        healthPoints: entity.healthPoints,
        behaviour: entity.behaviour,
      })
      expect(rosters).toEqual({
        overworld: {
          entities: [
            persisted(zombie(0)),
            { ...persisted(droppedApple), behaviour: { ...drop, customName: 'kept' } },
          ],
          nextSerial: 3,
        },
        nether: {
          entities: [{ ...persisted(netherZombie), id: mintEntityId(EntityKind('zombie'), 2) }],
          nextSerial: 3,
        },
        end: { entities: [], nextSerial: 3 },
      })
    }))
})
