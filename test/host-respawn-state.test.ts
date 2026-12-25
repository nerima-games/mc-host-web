import { StackCount, blockIdOf, chunkCoordOfBlock, defaultBlockState, encodeBlockState, itemStack, type BlockId, type BlockType } from '@nerima-games/mc-kernel'
import { CropSnapshotSchema, EntitySerial, emptyBrewingState } from '@nerima-games/mc-sim'
import { castFishing, emptyStatusEffectState, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { NoiseSeed, generatedChunkSource } from '@nerima-games/mc-worldgen'
import { PlayerId, WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostRespawn, restoreHostRespawnLocation } from '../apps/web/entrypoints/host-respawn'
import { createHostFishingState } from '../apps/web/entrypoints/host-fishing'
import { createHostVehicleState } from '../apps/web/entrypoints/host-vehicles'
import { initializeHostOwners } from '../apps/web/entrypoints/host-world'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, type SessionState } from '../apps/web/session-persistence'
import { createServerBlockOverlay } from '../apps/web/server-block-overlay'
import { makeSessionChunkSourceFor } from '../apps/web/session-restoration'
import { emptySessionFields } from './fixtures/u9-session'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'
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

type Cell = Readonly<{ x: number; y: number; z: number }>

const reopenHost = async (dimension: SessionState['dimension']) => {
  // Built like the host builds a loaded session: a save with no recorded spawn keeps the origin column.
  const generatedWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension, spawnX: 0.5, spawnZ: 0.5 }))
  const loadedSessionState: SessionState = {
    ...emptySessionFields, seed: 8675309, dimension,
    player: await Effect.runPromise(generatedWorld.player.pose),
    storage: await Effect.runPromise(generatedWorld.inventory.storageSnapshot),
    containerStorage: await Effect.runPromise(generatedWorld.inventory.containerStorageSnapshot),
    vitals: await Effect.runPromise(generatedWorld.vitals.snapshot),
    time: { ticks: 0, dayLengthTicks: 24_000 }, weather: { weather: 'clear', remainingSecs: 120 },
    redstone: { levers: [], outputs: [] }, furnaces: [], portals: [],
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

const saveUnloadedBedChunk = async (bedPosition: ReturnType<typeof makeRespawn>['bed']['bedPosition'], block: BlockId) => {
  const archive = createChunkArchive()
  const serverBlocks = createServerBlockOverlay()
  const seed = 8675309
  const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
    seed, dimension: 'overworld',
    chunkSource: serverBlocks.over(
      'overworld',
      makeSessionChunkSourceFor('overworld', archive.restore, generatedChunkSource(NoiseSeed(seed))),
    ),
    spawnX: 0.5,
    spawnZ: 0.5,
  }))
  const store = world.worldgenChunkStore
  const coord = chunkCoordOfBlock(bedPosition)
  await Effect.runPromise(store.load(coord))
  await Effect.runPromise(store.setBlock(bedPosition, block))
  const snapshot = await Effect.runPromise(store.snapshot(coord))
  if (snapshot === undefined) throw new Error('bed chunk was not resident')
  archive.put('overworld', snapshot)
  await Effect.runPromise(store.unload(coord))
  return { world, store, coord, serverBlocks }
}

describe('host respawn state', () => {
  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('judges a bed in an unloaded chunk by its saved $block and leaves the chunk unloaded', async ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    const { world, store, coord } = await saveUnloadedBedChunk(host.bed.bedPosition, Option.getOrThrow(blockIdOf(block)))
    createHostRespawn({ ...host.context, getDimension: () => ({ chunkStore: world.chunkStore }) } as unknown as Parameters<typeof createHostRespawn>[0])()
    expect(host.sleep.respawnLocation.get()).toEqual(valid ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: valid ? host.bed.position : { x: 0, y: 0, z: 0 } }, 'overworld',
    )
    expect(await Effect.runPromise(store.isLoaded(coord))).toBe(false)
  })
  it.each(['overworld', 'nether', 'end'] as const)('respawns at the overworld spawn after reopening a save made in the %s', async (dimension) => {
    const reopened = await reopenHost(dimension)
    const originWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const host = makeRespawn(Option.getOrThrow(blockIdOf('stone')))
    host.sleep.respawnLocation.set(null)
    createHostRespawn({ ...host.context, initialSpawnPose: reopened.initialSpawnPose, initialSpawnDimension: reopened.initialSpawnDimension })()
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(await Effect.runPromise(originWorld.player.pose), 'overworld')
  })

  it.each(['nether', 'end'] as const)('keeps the bed after reopening a save made in the %s', async (dimension) => {
    const reopened = await reopenHost(dimension)
    const host = makeRespawn(Option.getOrThrow(blockIdOf('bed')))
    const { world } = await saveUnloadedBedChunk(host.bed.bedPosition, Option.getOrThrow(blockIdOf('bed')))
    createHostRespawn({
      ...host.context,
      initialSpawnPose: reopened.initialSpawnPose,
      initialSpawnDimension: reopened.initialSpawnDimension,
      getDimension: (requested: string) => {
        expect(requested).toBe('overworld')
        return { chunkStore: world.chunkStore }
      },
    } as unknown as Parameters<typeof createHostRespawn>[0])()
    expect(host.sleep.respawnLocation.get()).toEqual(host.bed)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ ...reopened.initialSpawnPose, feetPosition: host.bed.position }, 'overworld')
  })

  const peerAir = { _tag: 'BlockBreak', player: PlayerId.make('peer'), world: WorldId.make('overworld') } as const
  const peerPlace = (block: BlockType) => ({
    _tag: 'BlockPlace', player: PlayerId.make('peer'), world: WorldId.make('overworld'), block,
    state: Result.getOrThrow(encodeBlockState(
      Option.getOrThrow(blockIdOf(block)),
      Result.getOrThrow(defaultBlockState(Option.getOrThrow(blockIdOf(block)))),
    )),
  }) as const
  const peerSnapshot = {
    _tag: 'WorldSnapshot', revision: 1, seed: 8675309, world: WorldId.make('overworld'),
    levers: [], players: [], poweredRails: [],
  } as const
  it.each([
    { edit: 'break', saved: 'bed', message: (at: Cell) => ({ ...peerAir, at }), kept: false },
    { edit: 'stone placement', saved: 'bed', message: (at: Cell) => ({ ...peerPlace('stone'), at }), kept: false },
    { edit: 'world snapshot without the bed', saved: 'bed', message: (at: Cell) => ({ ...peerSnapshot, blocks: [{ at, block: null, world: WorldId.make('overworld') }] }), kept: false },
    { edit: 'world snapshot with the bed', saved: 'stone', message: (at: Cell) => ({ ...peerSnapshot, blocks: [{ at, block: 'bed', world: WorldId.make('overworld') }] }), kept: true },
    { edit: 'bed placement', saved: 'bed', message: (at: Cell) => ({ ...peerPlace('bed'), at }), kept: true },
    { edit: 'break in the nether', saved: 'bed', message: (at: Cell) => ({ ...peerAir, world: WorldId.make('nether'), at }), kept: true },
    { edit: 'break of the block above', saved: 'bed', message: (at: Cell) => ({ ...peerAir, at: { ...at, y: at.y + 1 } }), kept: true },
  ] as const)('after a peer $edit over a saved $saved in an unloaded chunk, keeps the respawn bed: $kept', async ({ saved, message, kept }) => {
    const multiplayer = await makeMultiplayerClientHarness()
    const host = makeRespawn(Option.getOrThrow(blockIdOf('bed')))
    const { world, serverBlocks } = await saveUnloadedBedChunk(host.bed.bedPosition, Option.getOrThrow(blockIdOf(saved)))
    Object.assign(multiplayer.context.services, {
      getOrCreateDimensionChunkContext: (dimension: 'overworld') => ({ dimension, chunkStore: world.chunkStore }),
      rememberServerBlock: serverBlocks.record,
    })

    multiplayer.deliver(message(host.bed.bedPosition) as NetworkMessage)
    createHostRespawn({
      ...host.context,
      getDimension: () => ({ chunkStore: world.chunkStore }),
      isMultiplayer: () => true,
      sendRespawn: () => {},
    } as unknown as Parameters<typeof createHostRespawn>[0])()

    expect(multiplayer.context.state.multiplayerRejection).toBe('')
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: kept ? host.bed.position : { x: 0, y: 0, z: 0 } }, 'overworld',
    )
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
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
