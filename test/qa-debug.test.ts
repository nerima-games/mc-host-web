import { describe, expect, it, vi } from 'vitest'
import { Effect, Layer, Option, Schema } from 'effect'
import { AIR_BLOCK_ID, BlockAxis, ChunkAxis, NonNegativeTickCount, QaNamespaceNameSchema, QaOperationNameSchema, WorldId, blockIdOf, blockPosition, chunkCoord } from '@nerima-games/mc-kernel'
import { UNCHANGED, changed, makeBrewingService, makeTimeService, makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, CHUNK_VOLUME, ChunkCapacity, makeChunkStore, type ChunkBiomeType } from '@nerima-games/mc-worldgen'
import { GAMEPLAY_BREWING_OWNER_ID, GAMEPLAY_CROPS_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_STATUS_EFFECTS_OWNER_ID, GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, initialEcosystemMobState, makeGameplayFrameStateForOwner, makeInMemoryWorld, snapshotStatusEffects, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { makeDebugNamespaces } from '../apps/web/qa-debug'
import { createScreensFlushHold, createScreensLoadingHold } from '../apps/web/qa-screens-debug'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'

const fixture = async (enabled: boolean) => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('qa-debug-test'), owners: gameplayOwnerRegistrations() }))
  const memory = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  const world = await Effect.runPromise(makeOwnerBackedWorld({ coordinator, world: memory, ownerIds: { player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID } }))
  const time = await Effect.runPromise(makeTimeService())
  const chunkStore = await Effect.runPromise(makeChunkStore((coord) => Effect.succeed({ coord, blocks: new Uint16Array(CHUNK_VOLUME).fill(AIR_BLOCK_ID), biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, (): ChunkBiomeType => 'PLAINS') }), ChunkCapacity(4)))
  await Effect.runPromise(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
  const gameplayState = await Effect.runPromise(makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }))
  const commit = { coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, cropOwnerId: GAMEPLAY_CROPS_OWNER_ID, droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID, statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID, villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID, brewingService: await Effect.runPromise(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)) }
  let swimming = initialPlayerSwimmingRuntimeState()
  const markRedstoneDirty = vi.fn()
  const namespaces = makeDebugNamespaces({ enabled, world, time, loadingHold: createScreensLoadingHold(undefined), flushHold: createScreensFlushHold(), saveHold: createScreensFlushHold('holdSave'), setPointerState: () => {}, setLanguage: () => {}, freeze: () => {}, unfreeze: () => {}, armTravelFreeze: () => {}, markRedstoneDirty, chunkStore, gameplayState, commit, getSwimmingState: () => swimming, setSwimmingState: (next) => { swimming = next }, atFrameBoundaryEffect: (work) => work, markSessionDirty: () => {}, renderPlayerUi: () => {} })
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]
  if (!transport) throw new Error('missing transport')
  const dispatch = (name: string, input: unknown) => transport.dispatch(Schema.decodeUnknownSync(QaNamespaceNameSchema)('world.debug'), Schema.decodeUnknownSync(QaOperationNameSchema)(name), input)
  return { markRedstoneDirty, world, time, chunkStore, gameplayState, commit, transport, dispatch }
}

describe('world.debug', () => {
  it('is absent when disabled', async () => {
    const f = await fixture(false)
    expect(await f.dispatch('setTime', 0)).toMatchObject({ _tag: 'Failure', error: { _tag: 'QaOperationNotFound' } })
  })
  it('sets up world state and counts every dispatch', async () => {
    const f = await fixture(true)
    const run = async (name: string, input: unknown) => expect(await f.dispatch(name, input)).toMatchObject({ _tag: 'Success' })
    await run('give', { item: 'stone', count: 3 })
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(3)
    await run('setTime', 12000)
    expect(Effect.runSync(f.time.snapshot).ticks).toBe(12000)
    await run('setVitals', { health: 5, hunger: 4, oxygen: 10 })
    expect(Effect.runSync(f.world.vitals.snapshot)).toMatchObject({ healthPoints: 5, hungerPoints: 4 })
    const position = blockPosition(BlockAxis(1), BlockAxis(10), BlockAxis(1))
    for (const block of ['stone', 'stone', 'air'] as const) {
      await run('setBlock', { block, x: 1, y: 10, z: 1 })
      expect(Effect.runSync(f.chunkStore.getBlock(position))).toMatchObject({ block: Option.getOrThrow(blockIdOf(block)) })
    }
    expect(f.markRedstoneDirty, 'the repeated block writes nothing').toHaveBeenCalledTimes(2)
    const pose = Effect.runSync(f.world.player.pose)
    await run('spawn', { kind: 'zombie', x: 1, y: 0, z: 0 })
    expect(Effect.runSync(f.world.entities.snapshot).entities).toMatchObject([{ kind: 'zombie', feetPosition: { x: pose.feetPosition.x + 1, y: pose.feetPosition.y, z: pose.feetPosition.z } }])
    const effects = { effects: [{ type: 'speed', remainingSecs: 30, pulseClockSecs: 0, amplifier: 0 }] }
    await run('setStatusEffects', effects)
    expect(Effect.runSync(snapshotStatusEffects(f.gameplayState, f.commit))).toMatchObject(effects)
    expect(f.transport.stateChangingQaCommands).toBe(8)
  })
  it('grants experience on top of what the player has', async () => {
    const f = await fixture(true)
    for (const amount of [40, 32]) expect(await f.dispatch('grantExperience', { amount })).toMatchObject({ _tag: 'Success' })
    expect(Effect.runSync(f.world.vitals.snapshot).totalExperience).toBe(72)
    expect(Effect.runSync(f.world.vitals.view).experienceLevel).toBe(6)
    expect(await f.dispatch('grantExperience', { amount: 0 })).toMatchObject({ _tag: 'Failure' })
  })
  it('ages every animal without going below zero', async () => {
    const f = await fixture(true)
    await f.dispatch('spawn', { kind: 'sheep', x: 0, y: 0, z: 0 })
    await f.dispatch('spawn', { kind: 'zombie', x: 1, y: 0, z: 0 })
    const zombie = Effect.runSync(f.world.entities.snapshot).entities[1]
    const animal = { growthTicks: NonNegativeTickCount(24_000), loveTicks: NonNegativeTickCount(600), breedingCooldownTicks: NonNegativeTickCount(6_000), sheared: true }
    Effect.runSync(f.world.entities.sweep((entity) => ({
      transition: entity.kind === 'sheep'
        ? changed({ feetPosition: entity.feetPosition, healthPoints: entity.healthPoints, behaviour: { ...initialEcosystemMobState(), animal } })
        : UNCHANGED,
      emit: undefined,
    })))
    expect(await f.dispatch('ageAnimals', { ticks: 23_900 })).toMatchObject({ _tag: 'Success' })
    const [sheep, unchanged] = Effect.runSync(f.world.entities.snapshot).entities
    expect(sheep?.behaviour).toMatchObject({ animal: { growthTicks: 100, loveTicks: 600, breedingCooldownTicks: 0, sheared: true } })
    expect(unchanged).toEqual(zombie)
    expect(await f.dispatch('ageAnimals', { ticks: -1 })).toMatchObject({ _tag: 'Failure' })
  })
  it('spawns entities that have no behaviour', async () => {
    const f = await fixture(true)
    for (const kind of ['tnt', 'arrow', 'eye_of_ender']) {
      expect(await f.dispatch('spawn', { kind, x: 0, y: 0, z: 0 })).toMatchObject({ _tag: 'Success', value: { kind, id: expect.any(String) } })
    }
    expect(Effect.runSync(f.world.entities.snapshot).entities.map(({ kind }) => kind)).toEqual(['tnt', 'arrow', 'eye_of_ender'])
  })
  it('rejects invalid inputs without changing the world', async () => {
    const f = await fixture(true)
    const position = blockPosition(BlockAxis(1), BlockAxis(10), BlockAxis(1))
    const initialBlock = Effect.runSync(f.chunkStore.getBlock(position))
    const initialEffects = Effect.runSync(snapshotStatusEffects(f.gameplayState, f.commit))
    for (const [name, input] of [
      ['setBlock', { block: 'bad', x: 1, y: 10, z: 1 }],
      ['setBlock', { block: 'stone', x: 1.5, y: 10, z: 1 }],
      ['setBlock', { block: 'stone', x: 1, y: -1, z: 1 }],
      ['setBlock', { block: 'stone', x: 1, y: CHUNK_HEIGHT, z: 1 }],
      ['setBlock', { block: 'stone', x: CHUNK_SIZE_XZ + 1, y: 10, z: 1 }],
      ['spawn', { kind: 'bad', x: 0, y: 0, z: 0 }],
      ['setStatusEffects', { effects: [{ type: 'bad' }] }],
    ] as const) {
      expect(await f.dispatch(name, input)).toMatchObject({ _tag: 'Failure' })
      expect(Effect.runSync(f.chunkStore.getBlock(position))).toEqual(initialBlock)
      expect(Effect.runSync(snapshotStatusEffects(f.gameplayState, f.commit))).toEqual(initialEffects)
    }
    expect(Effect.runSync(f.world.entities.snapshot).entities).toHaveLength(0)
    expect(f.transport.stateChangingQaCommands).toBe(7)
  })
})
