import { StackCount, blockIdOf, chunkCoordOfBlock, itemStack, type BlockId } from '@nerima-games/mc-kernel'
import { CropSnapshotSchema, EntitySerial, emptyBrewingState } from '@nerima-games/mc-sim'
import { castFishing, emptyStatusEffectState, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { NoiseSeed, chunkSnapshotOf, generatedChunkSource, type ChunkWithBlockStates } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createHostRespawn, restoreHostRespawnLocation } from '../apps/web/entrypoints/host-respawn'
import { createHostFishingState } from '../apps/web/entrypoints/host-fishing'
import { createHostVehicleState } from '../apps/web/entrypoints/host-vehicles'
import { initializeHostOwners } from '../apps/web/entrypoints/host-world'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, type SessionState } from '../apps/web/session-persistence'
import { makeSessionChunkSourceFor } from '../apps/web/session-restoration'
import { emptySessionFields } from './fixtures/u9-session'
import { createHostSwimmingState, initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { createHostProjectileState, initialProjectileRuntimeState } from '../apps/web/projectile-runtime'
import { createHostEyeOfEnderState, initialEyeOfEnderRuntimeState } from '../apps/web/eye-of-ender-runtime'
import { createHostSleepState, enterSleep } from '../apps/web/sleep-runtime'
import { createMutableState } from '../apps/web/mutable-state'

const makeRespawn = (bedBlock: BlockId) => {
  const projectile = createHostProjectileState()
  const eye = createHostEyeOfEnderState()
  const fishing = createHostFishingState()
  const swimming = createHostSwimmingState()
  const sleep = createHostSleepState()
  const vehicle = createHostVehicleState(Option.none())
  const bed = Result.getOrThrow(restoreHostRespawnLocation({
    dimension: 'overworld',
    position: { x: 4, y: 65, z: 8 },
  }))
  if (bed === null) throw new Error('bed fixture was not restored')
  const cast = castFishing({
    ...Result.getOrThrow(itemStack('fishing_rod', StackCount(1))),
    durability: { current: 64, max: 64 },
  }, { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true }, {
    wait: 0.25, category: 0.5, item: 0.75,
  })
  if (cast._tag !== 'Cast') throw new Error('fishing fixture failed to cast')
  projectile.projectileRuntimeState.set({ ...initialProjectileRuntimeState(), nextId: 4 })
  eye.eyeOfEnderRuntimeState.set({ ...initialEyeOfEnderRuntimeState(), nextId: 5 })
  swimming.swimmingState.set({ ...initialPlayerSwimmingRuntimeState(), active: true })
  fishing.fishingSession.set(cast.session)
  fishing.fishingWater.set({ dimension: 'overworld', position: { x: 8, y: 64, z: 8 } })
  fishing.fishingResult.set('caught')
  vehicle.mountedVehicleId.set('v:1')
  sleep.respawnLocation.set(bed)
  sleep.sleepRuntimeState.set(enterSleep(enterSleep(sleep.sleepRuntimeState.get(), 'local', bed), 'remote', bed))
  const presentSwimmingState = vi.fn()
  const markSessionDirty = vi.fn()
  const restore = vi.fn(() => Effect.void)
  const dismount = vi.fn(() => Effect.void)
  const getBlock = vi.fn(() => Effect.succeed({ _tag: 'Block', block: bedBlock }))
  const context = {
    projectile: projectile.projectileRuntimeState,
    eyeOfEnder: eye.eyeOfEnderRuntimeState,
    mountedVehicleId: vehicle.mountedVehicleId,
    vehicleById: () => ({ id: 'v:1' }), vehicleService: { dismount }, localVehicleOccupant: 'local-player',
    fishingSession: fishing.fishingSession,
    fishingWater: fishing.fishingWater,
    setFishingResult: fishing.fishingResult.set,
    swimmingState: swimming.swimmingState,
    respawnLocation: sleep.respawnLocation,
    sleepState: sleep.sleepRuntimeState,
    deathDropDimension: createMutableState(undefined),
    gameplayState: {
      hostileContactCooldowns: Effect.runSync(Ref.make(new Map())),
      playerDamages: Effect.runSync(Ref.make([])),
      spawnAttempts: Effect.runSync(Ref.make([])),
      mobDrops: Effect.runSync(Ref.make([])),
      survivalHunger: { respawn: Effect.void },
    },
    observedMobDrops: [],
    player: { restore },
    initialSpawnPose: { feetPosition: { x: 0, y: 0, z: 0 } },
    initialSpawnDimension: 'overworld',
    getDimension: () => ({ chunkStore: { getBlock, isLoaded: () => Effect.succeed(true) } }),
    playerId: () => 'local',
    isMultiplayer: () => false,
    resetPrimaryAttackGesture: () => {}, resetBowUse: () => {},
    presentSwimmingState, alignActiveDimension: () => true,
    resetSimState: () => {}, setInventoryOpen: () => {},
    syncTouchControls: () => {}, renderPlayerUi: () => {}, markSessionDirty,
  } as unknown as Parameters<typeof createHostRespawn>[0]
  return { context, bed, projectile, eye, fishing, swimming, sleep, vehicle, presentSwimmingState, markSessionDirty, restore, dismount, getBlock }
}

const reopenHost = async (dimension: SessionState['dimension']) => {
  // Built like the host builds it, which pins a new world's spawn to the origin column.
  const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension, spawnX: 0.5, spawnZ: 0.5 }))
  const loadedSessionState: SessionState = {
    ...emptySessionFields, seed: 8675309, dimension,
    player: await Effect.runPromise(generatedWorld.player.pose),
    storage: await Effect.runPromise(generatedWorld.inventory.storageSnapshot),
    containerStorage: await Effect.runPromise(generatedWorld.inventory.containerStorageSnapshot),
    vitals: await Effect.runPromise(generatedWorld.vitals.snapshot),
    time: { ticks: 0, dayLengthTicks: 24_000 }, weather: { weather: 'clear', remainingSecs: 120 },
    redstone: { levers: [] }, furnaces: [], portals: [],
    crops: await Effect.runPromise(Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] })),
    entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE, brewing: Result.getOrThrow(emptyBrewingState()),
    statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
  }
  const host = await initializeHostOwners({ generatedWorld, perfDebug: false, loadedSessionState,
    initialEntities: { entities: [], nextSerial: EntitySerial(0) }, sessionId: 'reopened-respawn-test',
    getChunkStore: () => generatedWorld.worldgenChunkStore, failBoot: vi.fn() })
  if (host === undefined) throw new Error('host owners were not initialized')
  return host
}

describe('host respawn state', () => {
  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('judges a bed in an unloaded chunk by its saved $block and leaves the chunk unloaded', async ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    const savedChunks = new Map<string, ChunkWithBlockStates>()
    const seed = 8675309
    const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
      seed, dimension: 'overworld',
      chunkSource: makeSessionChunkSourceFor('overworld', savedChunks, generatedChunkSource(NoiseSeed(seed))),
    }))
    const store = world.worldgenChunkStore
    const coord = chunkCoordOfBlock(host.bed.bedPosition)
    await Effect.runPromise(store.load(coord))
    await Effect.runPromise(store.setBlock(host.bed.bedPosition, Option.getOrThrow(blockIdOf(block))))
    const snapshot = await Effect.runPromise(store.snapshot(coord))
    if (snapshot === undefined) throw new Error('bed chunk was not resident')
    savedChunks.set(`overworld:${coord.cx},${coord.cz}`, chunkSnapshotOf(snapshot))
    await Effect.runPromise(store.unload(coord))
    createHostRespawn({ ...host.context, getDimension: () => ({ chunkStore: world.chunkStore }) } as unknown as Parameters<typeof createHostRespawn>[0])()
    expect(host.sleep.respawnLocation.get()).toEqual(valid ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: valid ? host.bed.position : { x: 0, y: 0, z: 0 } }, 'overworld',
    )
    expect(await Effect.runPromise(store.isLoaded(coord))).toBe(false)
  })
  it.each(['overworld', 'nether', 'end'] as const)('respawns at the overworld spawn after reopening a save made in the %s', async (dimension) => {
    const reopened = await reopenHost(dimension)
    const newWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const host = makeRespawn(Option.getOrThrow(blockIdOf('stone')))
    host.sleep.respawnLocation.set(null)
    createHostRespawn({ ...host.context, initialSpawnPose: reopened.initialSpawnPose, initialSpawnDimension: reopened.initialSpawnDimension })()
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(await Effect.runPromise(newWorld.player.pose), 'overworld')
  })

  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('resets shared states and restores the expected position when bed is $block', ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    createHostRespawn(host.context)()
    expect(host.getBlock).toHaveBeenCalledExactlyOnceWith(host.bed.bedPosition)
    expect(host.projectile.projectileRuntimeState.get()).toEqual(initialProjectileRuntimeState())
    expect(host.eye.eyeOfEnderRuntimeState.get()).toEqual(initialEyeOfEnderRuntimeState())
    expect(host.swimming.swimmingState.get()).toEqual(initialPlayerSwimmingRuntimeState())
    expect(host.fishing.fishingSession.get()).toBeUndefined()
    expect(host.fishing.fishingWater.get()).toBeUndefined()
    expect(host.fishing.fishingResult.get()).toBe('idle')
    expect(host.vehicle.mountedVehicleId.get()).toBeUndefined()
    expect(host.dismount).toHaveBeenCalledExactlyOnceWith('v:1', 'local-player')
    expect(host.sleep.sleepRuntimeState.get().sleepers.map(({ playerId }) => playerId)).toEqual(['remote'])
    expect(host.sleep.respawnLocation.get()).toEqual(valid ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: valid ? host.bed.position : { x: 0, y: 0, z: 0 } }, 'overworld',
    )
    expect(host.presentSwimmingState).toHaveBeenCalledOnce()
    expect(host.markSessionDirty).toHaveBeenCalledOnce()
  })
})
