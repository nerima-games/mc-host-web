import { BlockAxis, PositionAxis, StackCount, blockIdOf, blockPosition, position, chunkCoordOfBlock, defaultBlockState, encodeBlockState, itemStack, type BlockId, type BlockType } from '@nerima-games/mc-kernel'
import { CropSnapshotSchema, EntitySerial } from '@nerima-games/mc-sim'
import { castFishing, emptyStatusEffectState, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { NoiseSeed, generatedChunkSource } from '@nerima-games/mc-worldgen'
import { PlayerId, WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostRespawn, respawnFeetPosition, restoreHostRespawnLocation } from '../apps/web/entrypoints/host-respawn'
import { createHostFishingState } from '../apps/web/entrypoints/host-fishing'
import { createHostVehicleState } from '../apps/web/entrypoints/host-vehicles'
import { initializeHostOwners } from '../apps/web/entrypoints/host-world'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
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
import { suffocationAt } from './helpers/suffocation'

/** Above the middle of the bed that `makeRespawn` saves at the corner of its cell. */
const BED_CENTRE = { x: 4.5, y: 65, z: 8.5 }
/** Open air in the fixture and above the generated terrain. */
const WORLD_SPAWN = { x: 0.5, y: 200, z: 0.5 }
const blockId = (type: BlockType): BlockId => Option.getOrThrow(blockIdOf(type))
const cellAt = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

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
  const getBlock = vi.fn((cell: Cell) => Effect.succeed({
    _tag: 'Block',
    block: cell.x === bed.bedPosition.x && cell.y === bed.bedPosition.y && cell.z === bed.bedPosition.z ? bedBlock : blockId('air'),
  }))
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
    initialSpawnPose: { feetPosition: WORLD_SPAWN },
    initialSpawnDimension: 'overworld',
    random: () => 0,
    getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }),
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
    entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE, brewing: { stands: [] },
    statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
  }
  const host = await initializeHostOwners({ generatedWorld, perfDebug: false, loadedSessionState, isMultiplayer: false, containerBreak: { metadata: createItemMetadataStore(), getTick: () => 0, markDirty: () => undefined },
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
  for (const above of [1, 2]) {
    await Effect.runPromise(store.setBlock(cellAt(bedPosition.x, bedPosition.y + above, bedPosition.z), blockId('air')))
  }
  const snapshot = await Effect.runPromise(store.snapshot(coord))
  if (snapshot === undefined) throw new Error('bed chunk was not resident')
  archive.put('overworld', snapshot)
  await Effect.runPromise(store.unload(coord))
  return { world, store, coord, serverBlocks }
}

type Room = Readonly<{ x: readonly [number, number]; y: readonly [number, number]; z: readonly [number, number] }>

/** The saved bed inside solid stone, with only these rooms (inclusive cell ranges) dug out around it. */
const bedInStone = async (rooms: ReadonlyArray<Room>, harmful: ReadonlyArray<readonly [x: number, y: number, z: number, type: BlockType]> = []) => {
  const host = makeRespawn(blockId('bed'))
  const { world, coord } = await saveUnloadedBedChunk(host.bed.bedPosition, blockId('bed'))
  const { chunkStore } = world
  await Effect.runPromise(chunkStore.load(coord))
  const fill = async ({ x, y, z }: Room, type: BlockType) => {
    for (let cx = x[0]; cx <= x[1]; cx += 1) {
      for (let cy = y[0]; cy <= y[1]; cy += 1) {
        for (let cz = z[0]; cz <= z[1]; cz += 1) await Effect.runPromise(chunkStore.setBlock(cellAt(cx, cy, cz), blockId(type)))
      }
    }
  }
  await fill({ x: [1, 7], y: [50, 70], z: [5, 11] }, 'stone')
  await fill({ x: [1, 7], y: [71, 74], z: [5, 11] }, 'air')
  for (const room of rooms) await fill(room, 'air')
  for (const [x, y, z, type] of harmful) await Effect.runPromise(chunkStore.setBlock(cellAt(x, y, z), blockId(type)))
  await Effect.runPromise(chunkStore.setBlock(host.bed.bedPosition, blockId('bed')))
  return { ...host, chunkStore, context: { ...host.context, getDimension: () => ({ chunkStore }) } as unknown as typeof host.context }
}

describe('host respawn state', () => {
  it.each(['stone', 'oak_stairs'] as const)('chooses a dry %s surface within the world spawn square for both return paths', (floor) => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.y === 63 ? floor : 'air'),
      state: cell.y === 63 && floor === 'oak_stairs' ? { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false } : {},
    })
    const context = { ...host.context, random: () => 0, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: -9.5, y: 64, z: -9.5 })
    createHostRespawn(context)()
    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: { x: -9.5, y: 64, z: -9.5 } }, 'overworld')
  })

  it.each(['water', 'hole', 'slab'] as const)('skips a column containing %s', (obstacle) => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.x === -10 && cell.z === -10
        ? obstacle === 'water' && cell.y === 64 ? 'water' : obstacle === 'slab' && cell.y === 64 ? 'stone_slab' : obstacle === 'slab' && cell.y === 63 ? 'stone' : 'air'
        : cell.y === 63 ? 'stone' : 'air'),
    })
    const context = { ...host.context, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: -9.5, y: 64, z: -8.5 })
  })

  it.each(['cauldron', 'water_cauldron', 'hopper'] as const)('skips an unsupported %s spawn floor', (floor) => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.y === 63 ? (cell.x === -10 && cell.z === -10 ? floor : 'stone') : 'air'),
    })
    const context = { ...host.context, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: -9.5, y: 64, z: -8.5 })
  })

  it('skips an unsupported floor in the world spawn fallback search', () => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.y === 100 ? 'water'
        : cell.y === 64 && cell.x === -1 ? 'stone'
          : cell.y === 63 ? (cell.x === 0 && cell.z === 0 ? 'cauldron' : 'stone') : 'air'),
    })
    const context = { ...host.context, initialSpawnPose: { feetPosition: { x: 0.05, y: 64, z: 0.5 } }, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: 1.5, y: 64, z: 0.5 })
  })

  it('does not keep an unsupported original world spawn when scattered candidates fail', () => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.y === 100 ? 'water'
        : cell.y === 63 ? (cell.x === 0 && cell.z === 0 ? 'cauldron' : 'stone') : 'air'),
    })
    const context = { ...host.context, initialSpawnPose: { feetPosition: { x: 0.5, y: 64, z: 0.5 } }, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: 1.5, y: 64, z: 0.5 })
  })

  it('can select the opposite edge of the spawn square', () => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = (cell: Cell) => Effect.succeed({ _tag: 'Block' as const, block: blockId(cell.y === 63 ? 'stone' : 'air') })
    const context = { ...host.context, random: () => 440 / 441, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: 10.5, y: 64, z: 10.5 })
  })

  it('borrows each candidate chunk once and unloads it after searching', () => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const loaded = new Set<string>()
    const key = ({ cx, cz }: { cx: number; cz: number }) => `${String(cx)},${String(cz)}`
    const load = vi.fn((coord: { cx: number; cz: number }) => Effect.sync(() => { loaded.add(key(coord)) }))
    const unload = vi.fn((coord: { cx: number; cz: number }) => Effect.sync(() => { loaded.delete(key(coord)) }))
    const getBlock = (cell: Cell) => Effect.succeed({
      _tag: 'Block' as const,
      block: blockId(cell.x === -10 && cell.z === -10 && cell.y === 64 ? 'water' : cell.y === 63 ? 'stone' : 'air'),
    })
    const chunkStore = { getBlock, getBlockWithState: getBlock, load, unload, isLoaded: (coord: { cx: number; cz: number }) => Effect.succeed(loaded.has(key(coord))) }
    const context = { ...host.context, getDimension: () => ({ chunkStore }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual({ x: -9.5, y: 64, z: -8.5 })
    expect(load).toHaveBeenCalledOnce()
    expect(unload).toHaveBeenCalledOnce()
    expect(loaded.size).toBe(0)
  })

  it('falls back to the original world spawn when no column has a floor', () => {
    const host = makeRespawn(blockId('air'))
    host.sleep.respawnLocation.set(null)
    const getBlock = () => Effect.succeed({ _tag: 'Block' as const, block: blockId('air') })
    const context = { ...host.context, getDimension: () => ({ chunkStore: { getBlock, getBlockWithState: getBlock, isLoaded: () => Effect.succeed(true) } }) } as unknown as typeof host.context
    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual(WORLD_SPAWN)
  })

  it.each([
    { name: 'a ceiling two blocks above the floor', rooms: [{ x: [3, 5], y: [64, 65], z: [7, 9] }], stands: { x: 5.5, y: 64, z: 8.5 } },
    { name: 'a floor one block below the bed', rooms: [{ x: [5, 5], y: [63, 64], z: [8, 8] }], stands: { x: 5.5, y: 63, z: 8.5 } },
    { name: 'a floor two blocks below the bed', rooms: [{ x: [5, 5], y: [62, 64], z: [8, 8] }], stands: { x: 5.5, y: 62, z: 8.5 } },
    { name: 'room only at one corner of the bed', rooms: [{ x: [3, 3], y: [64, 65], z: [7, 7] }], stands: { x: 3.5, y: 64, z: 7.5 } },
    { name: 'an unsupported cauldron beside the bed', rooms: [{ x: [3, 3], y: [64, 65], z: [8, 8] }, { x: [5, 5], y: [64, 65], z: [8, 8] }], harmful: [[5, 63, 8, 'cauldron']], stands: { x: 3.5, y: 64, z: 8.5 } },
    { name: 'a floor three blocks below the bed', rooms: [{ x: [5, 5], y: [61, 65], z: [8, 8] }], stands: null },
    { name: 'a ceiling one block above the floor', rooms: [{ x: [3, 5], y: [64, 64], z: [7, 9] }], stands: null },
    { name: 'stone on every side', rooms: [], stands: null },
    {
      name: 'lava on one side and a free place on the other',
      rooms: [{ x: [3, 5], y: [64, 65], z: [8, 8] }], harmful: [[5, 64, 8, 'lava']], stands: { x: 3.5, y: 64, z: 8.5 },
    },
    { name: 'only fire to stand in', rooms: [{ x: [5, 5], y: [64, 65], z: [8, 8] }], harmful: [[5, 64, 8, 'fire']], stands: null },
    { name: 'only a cactus to stand on', rooms: [{ x: [5, 5], y: [63, 65], z: [8, 8] }], harmful: [[5, 63, 8, 'cactus']], stands: null },
    {
      name: 'lava above it and a free place beside it',
      rooms: [{ x: [3, 4], y: [64, 66], z: [8, 8] }], harmful: [[4, 66, 8, 'lava']], stands: { x: 3.5, y: 64, z: 8.5 },
    },
  ] as ReadonlyArray<Readonly<{
    name: string; rooms: ReadonlyArray<Room>; harmful?: Parameters<typeof bedInStone>[1]; stands: Cell | null
  }>>)('with $name, respawns and returns from the End clear of the stone around the bed', async ({ rooms, harmful, stands }) => {
    const host = await bedInStone(rooms, harmful)
    const context = { ...host.context, random: () => 246 / 441 }
    const expected = stands ?? { x: 1.5, y: 71, z: 5.5 }

    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual(expected)
    createHostRespawn(context)()

    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: expected }, 'overworld')
    expect(host.sleep.respawnLocation.get()).toEqual(stands === null ? null : host.bed)
    expect(suffocationAt(host.chunkStore, expected)).toEqual([])
  })

  it.each([
    { name: 'open air', rooms: [], spawn: { x: 4.3, y: 71, z: 8.6 }, stands: { x: 4.5, y: 71, z: 8.5 } },
    { name: 'solid ground, below the surface', rooms: [], spawn: { x: 2.3, y: 67, z: 6.6 }, stands: { x: 2.5, y: 71, z: 6.5 } },
    { name: 'a gap one block high, above a room', rooms: [
      { x: [2, 2], y: [66, 66], z: [6, 6] }, { x: [2, 2], y: [62, 63], z: [6, 6] },
    ], spawn: { x: 2.5, y: 66, z: 6.5 }, stands: { x: 2.5, y: 71, z: 6.5 } },
    {
      name: 'solid ground, above a room with lava on its floor', rooms: [{ x: [2, 2], y: [62, 64], z: [6, 6] }],
      harmful: [[2, 62, 6, 'lava']], spawn: { x: 2.5, y: 66, z: 6.5 }, stands: { x: 2.5, y: 71, z: 6.5 },
    },
    {
      name: 'solid ground, under lava one block wide', rooms: [],
      harmful: [[2, 71, 6, 'lava']], spawn: { x: 2.3, y: 67, z: 6.6 }, stands: { x: 2.5, y: 71, z: 7.5 },
    },
    {
      name: 'solid ground without caves, under lava on every side', rooms: [],
      harmful: [1, 2, 3].flatMap((x) => [5, 6, 7].flatMap((z) => [
        [x, 71, z, 'lava'] as const,
        ...Array.from({ length: 50 }, (_, y) => [x, y, z, 'stone'] as const),
      ])),
      spawn: { x: 2.3, y: 67, z: 6.6 }, stands: { x: 2.5, y: 71, z: 8.5 },
    },
  ] as ReadonlyArray<Readonly<{
    name: string; rooms: ReadonlyArray<Room>; harmful?: Parameters<typeof bedInStone>[1]; spawn: Cell; stands: Cell
  }>>)('without a bed and with the world spawn in $name, respawns and returns from the End clear of blocks', async ({ rooms, harmful, spawn, stands }) => {
    const host = await bedInStone(rooms, harmful)
    host.sleep.respawnLocation.set(null)
    const context = {
      ...host.context, initialSpawnPose: { feetPosition: spawn }, random: () => 220 / 441,
    } as unknown as typeof host.context

    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual(stands)
    createHostRespawn(context)()

    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: stands }, 'overworld')
    expect(suffocationAt(host.chunkStore, stands)).toEqual([])
  })

  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('judges a bed in an unloaded chunk by its saved $block and leaves the chunk unloaded', async ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    const { world, store, coord } = await saveUnloadedBedChunk(host.bed.bedPosition, Option.getOrThrow(blockIdOf(block)))
    const spawn = { x: 28.5, y: 200, z: 31.5 }
    const spawnFloor = blockPosition(BlockAxis(28), BlockAxis(199), BlockAxis(31))
    const spawnCoord = chunkCoordOfBlock(spawnFloor)
    await Effect.runPromise(world.chunkStore.load(spawnCoord))
    await Effect.runPromise(world.chunkStore.setBlock(spawnFloor, blockId('stone')))
    for (const y of [200, 201]) {
      await Effect.runPromise(world.chunkStore.setBlock(blockPosition(BlockAxis(28), BlockAxis(y), BlockAxis(31)), blockId('air')))
    }
    createHostRespawn({
      ...host.context,
      initialSpawnPose: { ...host.context.initialSpawnPose, feetPosition: spawn },
      random: () => 220 / 441,
      getDimension: () => ({ chunkStore: world.chunkStore }),
    } as unknown as Parameters<typeof createHostRespawn>[0])()
    expect(host.sleep.respawnLocation.get()).toEqual(valid ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: valid ? BED_CENTRE : spawn }, 'overworld',
    )
    expect(await Effect.runPromise(store.isLoaded(coord))).toBe(false)
  })
  it.each(['overworld', 'nether', 'end'] as const)('respawns at the overworld spawn after reopening a save made in the %s', async (dimension) => {
    const reopened = await reopenHost(dimension)
    const originWorld = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const originPose = await Effect.runPromise(originWorld.player.pose)
    const host = makeRespawn(Option.getOrThrow(blockIdOf('stone')))
    host.sleep.respawnLocation.set(null)
    expect(reopened.initialSpawnPose).toEqual(originPose)
    createHostRespawn({ ...host.context, initialSpawnPose: reopened.initialSpawnPose, initialSpawnDimension: reopened.initialSpawnDimension })()
    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ ...originPose, feetPosition: BED_CENTRE }, 'overworld')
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
    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ ...reopened.initialSpawnPose, feetPosition: BED_CENTRE }, 'overworld')
  })

  it.each([
    ['the corner of the bed', { x: 4, y: 65, z: 8 }],
    ['the middle of the bed', BED_CENTRE],
  ])('respawns over the middle of a bed between walls, from a point saved at %s, without suffocating', async (_name, saved) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf('bed')))
    const { world, coord } = await saveUnloadedBedChunk(host.bed.bedPosition, Option.getOrThrow(blockIdOf('bed')))
    await Effect.runPromise(world.chunkStore.load(coord))
    for (const [x, y, z, type] of [
      [4, 65, 8, 'air'], [4, 66, 8, 'air'],
      [3, 66, 8, 'stone'], [5, 66, 8, 'stone'], [4, 66, 7, 'stone'], [4, 66, 9, 'stone'],
    ] as const) {
      await Effect.runPromise(world.chunkStore.setBlock(
        blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), Option.getOrThrow(blockIdOf(type)),
      ))
    }
    host.sleep.respawnLocation.set({ ...host.bed, position: position(PositionAxis(saved.x), PositionAxis(saved.y), PositionAxis(saved.z)) })

    createHostRespawn({ ...host.context, getDimension: () => ({ chunkStore: world.chunkStore }) } as unknown as Parameters<typeof createHostRespawn>[0])()

    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: BED_CENTRE }, 'overworld')
    expect(suffocationAt(world.chunkStore, BED_CENTRE)).toEqual([])
  })

  it('stands beside a bed at the corner of four unloaded chunks and leaves them all unloaded', async () => {
    const host = makeRespawn(blockId('bed'))
    const archive = createChunkArchive()
    const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
      seed: 8675309, dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5,
      chunkSource: makeSessionChunkSourceFor('overworld', archive.restore, generatedChunkSource(NoiseSeed(8675309))),
    }))
    const store = world.worldgenChunkStore
    const bed = Result.getOrThrow(restoreHostRespawnLocation({ dimension: 'overworld', position: { x: 0, y: 65, z: 0 } }))
    if (bed === null) throw new Error('bed fixture was not restored')
    const coords = [[0, 0], [-1, 0], [0, -1], [-1, -1]].map(([x = 0, z = 0]) => chunkCoordOfBlock(cellAt(x, 64, z)))
    for (const coord of coords) await Effect.runPromise(store.load(coord))
    for (let x = -2; x <= 2; x += 1) {
      for (let y = 60; y <= 67; y += 1) {
        for (let z = -2; z <= 2; z += 1) await Effect.runPromise(store.setBlock(cellAt(x, y, z), blockId('stone')))
      }
    }
    await Effect.runPromise(store.setBlock(bed.bedPosition, blockId('bed')))
    for (const y of [64, 65]) await Effect.runPromise(store.setBlock(cellAt(-1, y, -1), blockId('air')))
    for (const coord of coords) {
      const snapshot = await Effect.runPromise(store.snapshot(coord))
      if (snapshot === undefined) throw new Error('chunk was not resident')
      archive.put('overworld', snapshot)
      await Effect.runPromise(store.unload(coord))
    }
    host.sleep.respawnLocation.set(bed)

    createHostRespawn({ ...host.context, getDimension: () => ({ chunkStore: world.chunkStore }) } as unknown as typeof host.context)()

    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: { x: -0.5, y: 64, z: -0.5 } }, 'overworld')
    expect(await Promise.all(coords.map((coord) => Effect.runPromise(store.isLoaded(coord))))).toEqual([false, false, false, false])
  })

  it('unloads the chunks it borrowed when the next one cannot be read', async () => {
    const host = makeRespawn(blockId('bed'))
    const { world } = await saveUnloadedBedChunk(host.bed.bedPosition, blockId('bed'))
    const { chunkStore } = world
    const asked: Array<Parameters<typeof chunkStore.load>[0]> = []
    const failingStore = {
      ...chunkStore,
      load: (coord: Parameters<typeof chunkStore.load>[0]) => Effect.suspend(() => {
        asked.push(coord)
        return asked.length === 3 ? Effect.die('unreadable chunk') : chunkStore.load(coord)
      }),
    }
    host.sleep.respawnLocation.set(Result.getOrThrow(
      restoreHostRespawnLocation({ dimension: 'overworld', position: { x: 0, y: 65, z: 0 } }),
    ))
    const context = { ...host.context, getDimension: () => ({ chunkStore: failingStore }) } as unknown as typeof host.context

    expect(() => respawnFeetPosition(context)).toThrow('unreadable chunk')

    expect(asked).toHaveLength(3)
    expect(await Promise.all(asked.map((coord) => Effect.runPromise(chunkStore.isLoaded(coord))))).toEqual([false, false, false])
  })

  it.each([
    { name: 'the bed', bedAt: { x: 4, y: 65, z: 8 }, unreadable: [0, 0], stands: { x: 30.5, y: 64, z: 33.5 } },
    { name: 'the world spawn', bedAt: null, unreadable: [2, 2], stands: { x: 40.5, y: 65, z: 48.5 } },
    { name: 'the cells beside the bed', bedAt: { x: 0, y: 65, z: 8 }, unreadable: [-1, 0], stands: { x: 0.5, y: 65, z: 8.5 } },
  ])('completes the respawn and the return from the End, and keeps the bed, when the chunk of $name cannot be loaded', async ({ name, bedAt, unreadable, stands }) => {
    const host = makeRespawn(blockId('bed'))
    const bed = Result.getOrThrow(restoreHostRespawnLocation(bedAt === null ? null : { dimension: 'overworld', position: bedAt }))
    const { world } = await saveUnloadedBedChunk((bed ?? host.bed).bedPosition, blockId('bed'))
    const { chunkStore } = world
    const load = vi.fn((coord: Parameters<typeof chunkStore.load>[0]) => coord.cx === unreadable[0] && coord.cz === unreadable[1]
      ? Effect.fail({ _tag: 'ChunkPersistenceError' })
      : chunkStore.load(coord))
    host.sleep.respawnLocation.set(bed)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const context = {
      ...host.context, initialSpawnPose: { feetPosition: { x: 40.3, y: 200, z: 40.6 } }, random: () => name === 'the world spawn' ? 220 / 441 : 0,
      getDimension: () => ({ chunkStore: { ...chunkStore, load } }),
    } as unknown as typeof host.context

    expect(Result.getOrThrow(respawnFeetPosition(context))).toEqual(stands)
    createHostRespawn(context)()

    expect(host.restore).toHaveBeenCalledExactlyOnceWith({ feetPosition: stands }, 'overworld')
    expect(host.sleep.respawnLocation.get()).toEqual(bed)
    expect(host.markSessionDirty).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(await Promise.all(load.mock.calls.map(([coord]) => Effect.runPromise(chunkStore.isLoaded(coord))))).not.toContain(true)
    warn.mockRestore()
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
    const spawn = { x: 28.5, y: 200, z: 31.5 }
    const spawnFloor = blockPosition(BlockAxis(28), BlockAxis(199), BlockAxis(31))
    await Effect.runPromise(world.chunkStore.load(chunkCoordOfBlock(spawnFloor)))
    await Effect.runPromise(world.chunkStore.setBlock(spawnFloor, blockId('stone')))
    for (const y of [200, 201]) {
      await Effect.runPromise(world.chunkStore.setBlock(blockPosition(BlockAxis(28), BlockAxis(y), BlockAxis(31)), blockId('air')))
    }
    createHostRespawn({
      ...host.context,
      initialSpawnPose: { ...host.context.initialSpawnPose, feetPosition: spawn },
      random: () => 220 / 441,
      getDimension: () => ({ chunkStore: world.chunkStore }),
      isMultiplayer: () => true,
      sendRespawn: () => {},
    } as unknown as Parameters<typeof createHostRespawn>[0])()

    expect(multiplayer.context.state.multiplayerRejection).toBe('')
    expect(host.sleep.respawnLocation.get()).toEqual(kept ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: kept ? BED_CENTRE : spawn }, 'overworld',
    )
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('resets shared states and restores the expected position when bed is $block', ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    if (!valid) host.getBlock.mockImplementation((cell: Cell) => Effect.succeed({
      _tag: 'Block',
      block: cell.x === -10 && cell.y === 254 && cell.z === -10 ? blockId('stone')
        : cell.x === host.bed.bedPosition.x && cell.y === host.bed.bedPosition.y && cell.z === host.bed.bedPosition.z ? blockId('stone') : blockId('air'),
    }))
    createHostRespawn(host.context)()
    const stood = valid ? BED_CENTRE : { x: -9.5, y: 255, z: -9.5 }
    const expectedReads = valid ? [
      [host.bed.bedPosition],
      ...[stood.y, stood.y + 1, stood.y - 1, stood.y, stood.y + 1].map((y) => [cellAt(Math.floor(stood.x), y, Math.floor(stood.z))]),
    ] : [
      [host.bed.bedPosition],
      ...[255, 254, 254, 255, 254, 255, 256].map((y) => [cellAt(-10, y, -10)]),
    ]
    expect(host.getBlock.mock.calls).toEqual(expectedReads)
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
      { feetPosition: stood }, 'overworld',
    )
    expect(host.presentSwimmingState).toHaveBeenCalledOnce()
    expect(host.markSessionDirty).toHaveBeenCalledOnce()
  })
})
