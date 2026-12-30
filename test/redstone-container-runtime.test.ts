import { BlockAxis, BlockId, PositionAxis, blockPositionKeyOf, blockIdOf as registeredBlockIdOf, blockPosition as kernelBlockPosition, ChunkAxis, chunkCoord as kernelChunkCoord, DeltaTimeSecs, DimensionIdSchema, EpochMillis, FixedClockLayer, MonotonicTimeSecs, NonNegativeTickCount, WorldIdSchema, WorldWriteBatchSchema, capabilityOfBlockId, EnchantmentLevel, type WorldWriteBatch, type BlockType, type BlockPosition } from '@nerima-games/mc-kernel'
import { Context, Effect, Exit, Layer, Option, Ref, Result, Schema, Scope } from 'effect'
import {
  CONTAINER_STORAGE_SNAPSHOT_VERSION,
  containerIdAt,
  containerCapacity,
  EntitySerial,
  emptyBrewingState,
  setBrewingBottle,
  makeBrewingService,
  makeSimFrameState,
  makeTimeService,
  makeVehicleService,
  makeWorldCommitCoordinator,
  WorldRevisionConflict,
  itemStack as makeItemStack,
  type ItemStack,
} from '@nerima-games/mc-sim'
import {
  CHUNK_SIZE_XZ,
  CHUNK_VOLUME,
  ChunkCapacity,
  makeChunkStore,
  type ChunkStoreApi,
  type ChunkSource,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import {
  makeGeneratedWorld,
  spawnDroppedItems,
  DroppedItemOwnerSnapshotSchema,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
  gameplayOwnerRegistrations,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  type DroppedItemSpawn,
  type GeneratedWorld,
  type GameplayFrameState,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import {
  GAME_TICKS_PER_REDSTONE_TICK,
  RedstoneWorldRuntime,
  RedstoneWorldRuntimeLayer,
  makeRuntimeRedstoneStages,
  planPistonTransition,
  pistonPositionAt,
  PistonBlockOffsetSchema,
  type PistonFacing,
  type PistonMovementPlan,
  type PoweredPistonTransition,
  type RedstoneWorldSnapshot,
} from '@nerima-games/mx-redstone'
import { InMemoryStorageLayer } from '@nerima-games/mc-save'
import { composeGame } from '@nerima-games/mc-compose'
import { defaultBindings, INITIAL_INPUT_SEQUENCE, InputServiceLayer, NO_CHUNK_SYNC, NO_DRAW_TARGET, type InputSnapshot } from '@nerima-games/mc-render'
import { makeUiFrameState } from '@nerima-games/mx-ui'
import { describe, expect, it, vi } from 'vitest'
import { createContainerMachineStatus } from '../apps/web/container-machine-status'
import { makeBrewingStands } from '../apps/web/brewing-stands'
import {
  chestStorageSlotCount,
  containerKindForStorageBlock,
  makeRedstoneContainerRuntime,
  makeHostRedstoneContainerRuntime,
  type PressurePlateOccupancy,
  transferHopperItem,
  transferOneContainerItem,
  type ContainerTransferOperations,
  type HopperTransferOperations,
  type RedstoneBlockPosition,
  type RedstoneContainerRuntimeContext,
  type RedstoneDimensionChunkContext,
} from '../apps/web/redstone-container-runtime'
import type { DroppedItemMetadata } from '../apps/web/dropped-item-metadata'
import { createHostRedstoneState } from '../apps/web/entrypoints/host-redstone'
import { withEnchantments } from '../apps/web/enchanted-item-state'
import { mendingBook, STORED_MENDING } from './fixtures/enchanted-book'
import { loadSession, loadSessionChunks, saveSession, snapshotResidentChunks } from '../apps/web/session-persistence'
import { sessionState } from './fixtures/session-state'
import { makeWorldWritePortFromCoordinator } from '../apps/web/world-write-port'
import { makeOwnerBackedHost } from '../apps/web/owner-backed-services'
import { gameplayStagesWithFluidNotification, makeHostServiceContext, registerHostModules } from '../apps/web/host-modules'
import { createMutableState } from '../apps/web/mutable-state'
import { runTickFrameInput } from '../apps/web/tick/frame-input'
import type { H5aFrameInputContext } from '../apps/web/tick/h5a-context'
import { EMPTY_NATIVE_INPUT_QUEUE } from '../apps/web/native-input-queue'
import { makeHostGameplayBlockStateWorld } from '../apps/web/gameplay-block-state-world'
import { initializeSessionWorld } from '../apps/web/session-world'
import { snapshotOwnedSessionState } from '../apps/web/session-save-coordinator'
import { createDroppedItemLifetimeTracker } from '../apps/web/dropped-item-lifetime'
import { gameplayOwnerInitialState } from '../apps/web/session-restoration'

const blockLookup = vi.hoisted(() => ({ enabled: false, calls: 0 }))
vi.mock('@nerima-games/mc-kernel', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nerima-games/mc-kernel')>()
  return {
    ...original,
    blockIdOf: (...args: Parameters<typeof original.blockIdOf>) => {
      if (blockLookup.enabled) blockLookup.calls += 1
      return original.blockIdOf(...args)
    },
  }
})

// Fixtures use registered built-ins and valid stack/coordinate inputs.
const blockIdOf = (type: BlockType): BlockId => Option.getOrThrow(registeredBlockIdOf(type))
const blockPosition = (x: number, y: number, z: number): BlockPosition => kernelBlockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const itemStack = (...args: Parameters<typeof makeItemStack>): ItemStack => Result.getOrThrow(makeItemStack(...args))

const allAirChunkSource: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(blockIdOf('air')),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS'),
})

const makeRuntimeHarness = async (
  chunkSource: ChunkSource = allAirChunkSource,
  { leverStates, redstoneOutputs } = createHostRedstoneState(Option.none()),
) => {
  const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
    chunkSource,
    seed: 0,
    spawnX: 8,
    spawnZ: 8,
    dimension: 'overworld',
  }))
  const chunk = kernelChunkCoord(ChunkAxis(0), ChunkAxis(0))
  await Effect.runPromise(world.worldgenChunkStore.load(chunk))

  const scope = Effect.runSync(Scope.make())
  const redstoneContext = await Effect.runPromise(
    Effect.provideService(
      Layer.build(RedstoneWorldRuntimeLayer),
      Scope.Scope,
      scope,
    ),
  )
  const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
  const dimensionContext: RedstoneDimensionChunkContext = {
    dimension,
    chunkStore: world.chunkStore,
    worldgenChunkStore: world.worldgenChunkStore,
    streamLoaded: new Set<string>(),
  }
  const dimensionContexts = new Map<Dimension, RedstoneDimensionChunkContext>([
    [dimension, dimensionContext],
  ])
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: Schema.decodeUnknownSync(WorldIdSchema)('piston-test'),
    owners: [],
    chunkStores: { forDimension: () => world.worldgenChunkStore },
  }))
  const batches: Array<WorldWriteBatch> = []
  const port = makeWorldWritePortFromCoordinator(coordinator)
  const writeBlocks: RedstoneContainerRuntimeContext['writeBlocks'] = (worldDimension, edits) => Effect.gen(function* () {
    const batch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
      world: coordinator.worldId,
      expectedWorldRevision: yield* coordinator.revision,
      dimension: worldDimension,
      expectedDimensionRevision: yield* coordinator.dimensionRevision(worldDimension),
      edits,
    })
    batches.push(batch)
    yield* port.applyBatch(batch)
  })
  const redstoneDirty: Array<boolean> = []
  let sessionDirtyCalls = 0
  const runtimeContext: RedstoneContainerRuntimeContext = {
    dimensionContexts,
    world,
    writeBlocks,
    leverStates,
    redstoneOutputs,
    pressurePlateOccupancy: new Map<string, PressurePlateOccupancy>(),
    poweredRails: new Set<string>(),
    isMultiplayer: () => false,
    currentDimension: () => 'overworld',
    setRedstoneDirty: (dirty) => redstoneDirty.push(dirty),
    markSessionDirty: () => { sessionDirtyCalls += 1 },
    redstoneRuntime: Context.get(redstoneContext, RedstoneWorldRuntime),
    fireDispenser: () => Effect.die(new Error('unexpected dispenser action')),
    customNames: new Map<string, string>(),
    droppedItemMetadata: new Map<string, DroppedItemMetadata>(),
    containerMetadataKey: (containerId, slot) => `${containerId}:${String(slot)}`,
    copyItemMetadata: () => {},
    sameItemMetadata: () => true,
    deleteItemMetadata: () => {},
    containerMachineStatus: createContainerMachineStatus(),
    droppedItemMetadataKey: (worldDimension, entityId) => `${worldDimension}:${entityId}`,
    getGameplayTick: () => 0,
    asBlockPosition: (position) => blockPosition(position.x, position.y, position.z),
    leverKeyOf: ({ dimension: worldDimension, position }) => JSON.stringify([
      worldDimension,
      position.x,
      position.y,
      position.z,
    ]),
  }

  return {
    world,
    dimension,
    dimensionContext,
    coordinator,
    port,
    batches,
    runtimeContext,
    runtime: makeRedstoneContainerRuntime(runtimeContext),
    redstoneDirty,
    sessionDirtyCalls: () => sessionDirtyCalls,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  }
}

const readWorldBlock = (
  world: GeneratedWorld<MobBehaviour>,
  position: RedstoneBlockPosition,
) => Effect.runPromise(world.chunkStore.getBlock(blockPosition(position.x, position.y, position.z)))

type Harness = Awaited<ReturnType<typeof makeRuntimeHarness>>

const placeBlocks = async (harness: Harness, blocks: ReadonlyArray<readonly [RedstoneBlockPosition, BlockType]>) => {
  for (const [{ x, y, z }, type] of blocks) {
    await Effect.runPromise(harness.world.worldgenChunkStore.setBlock(blockPosition(x, y, z), blockIdOf(type)))
    await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(x, y, z), blockIdOf(type)))
  }
}

/** Syncs the scanned world, runs enough game ticks to settle, and returns what the host would write. */
const settleRedstone = async (harness: Harness, gameTicks?: number) => {
  Effect.runSync(harness.runtime.syncRedstoneSnapshot(harness.dimensionContext))
  return tickRedstone(harness, gameTicks)
}

const tickRedstone = async (harness: Harness, gameTicks = 8) => {
  const runtime = harness.runtimeContext.redstoneRuntime
  const stages = await Effect.runPromise(makeRuntimeRedstoneStages.pipe(Effect.provideService(RedstoneWorldRuntime, runtime)))
  for (let tick = 0; tick < gameTicks; tick += 1) {
    for (const stage of stages) await Effect.runPromise(stage.run(0.05 as never) as Effect.Effect<void>)
  }
  // A drain lists every change since the start, so only the last one per cell says how it settled.
  const settledOn = (changes: ReadonlyArray<{ readonly position: RedstoneBlockPosition; readonly on: boolean }>) => {
    const last = new Map(changes.map(({ position, on }) => [`${position.x},${position.y},${position.z}`, on]))
    return [...last].filter(([, on]) => on).map(([cell]) => cell)
  }
  const lamps = Effect.runSync(runtime.drainLampTransitions)
  const poweredChanges = Effect.runSync(runtime.drainPoweredComponentTransitions)
  return {
    lit: settledOn(lamps.map(({ position, lit }) => ({ position, on: lit }))),
    darkened: settledOn(lamps.map(({ position, lit }) => ({ position, on: !lit }))),
    powered: poweredChanges.map(({ powered }) => powered),
    opened: settledOn(poweredChanges.map(({ position, powered }) => ({ position, on: powered }))),
  }
}

const registeredFluidStage = async (harness: Harness, coordinator: Harness['coordinator'], state: GameplayFrameState, markRedstoneDirty: () => void) => {
  const scope = Effect.runSync(Scope.make())
  const services = await Effect.runPromise(Effect.provideService(Effect.gen(function* () {
    return makeHostServiceContext({
      time: yield* makeTimeService(), player: harness.world.player, vehicles: yield* makeVehicleService(),
      entities: harness.world.entities, chunkStore: harness.world.worldgenChunkStore,
      worldWrite: makeWorldWritePortFromCoordinator(coordinator),
      inputContext: yield* Layer.build(InputServiceLayer()),
      redstoneContext: Context.make(RedstoneWorldRuntime, harness.runtimeContext.redstoneRuntime),
    })
  }), Scope.Scope, scope))
  const dimensions = { overworld: harness.dimension, nether: Schema.decodeUnknownSync(DimensionIdSchema)('nether'), end: Schema.decodeUnknownSync(DimensionIdSchema)('end') }
  const modules = await Effect.runPromise(Effect.gen(function* () {
    return yield* registerHostModules({
      services, renderQuality: undefined, draw: NO_DRAW_TARGET, chunkSync: NO_CHUNK_SYNC,
      uiFrameState: yield* makeUiFrameState, simState: yield* makeSimFrameState, gameplayState: state,
      gameplayCommit: { coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID },
      gameplayBlockStateWorld: makeHostGameplayBlockStateWorld({ coordinator, chunkStores: { forDimension: () => harness.world.worldgenChunkStore }, dimensionIds: dimensions }),
      markRedstoneDirty, isActiveDimension: () => true, poweredRails: new Set(), leverKeyOf: (lever) => JSON.stringify(lever),
      getMountedVehicleId: () => undefined, setMountedVehicleId: () => {}, getVehicleControls: () => ({ throttle: 0, steering: 0 }),
      multiplayer: undefined, sendPortalUseCommand: () => false, isCreativeMode: false,
    })
  }))
  const stage = modules.find((module) => module.name === '@nerima-games/mx-gameplay')?.frameStages.find((candidate) => candidate.id === 'gameplay:fluids')
  if (stage === undefined) throw new Error('fluid stage is missing')
  return { stage, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}

it('turns off a lamp after lava washes away its redstone torch', async () => {
  const harness = await makeRuntimeHarness()
  try {
    await placeBlocks(harness, [
      [{ x: 6, y: 200, z: 7 }, 'redstone_torch'],
      [{ x: 6, y: 200, z: 6 }, 'stone'],
      [{ x: 7, y: 200, z: 6 }, 'redstone_lamp'],
      [{ x: 6, y: 200, z: 8 }, 'lava'],
      [{ x: 6, y: 199, z: 8 }, 'stone'],
    ])
    expect((await settleRedstone(harness)).lit).toContain('7,200,6')
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('fluid-test'),
      owners: gameplayOwnerRegistrations(),
      chunkStores: { forDimension: () => harness.world.worldgenChunkStore },
    }))
    const state = await Effect.runPromise(makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }))
    const dirty = createMutableState(false)
    const { stage, close } = await registeredFluidStage(harness, coordinator, state, () => dirty.set(true))
    await Effect.runPromise(Ref.set(state.fluidFrontier, [{ key: blockPositionKeyOf(blockPosition(6, 200, 8)), kind: 'lava' }]))
    for (let tick = 0; tick < 30; tick += 1) await Effect.runPromise(stage.run(0.05 as never) as Effect.Effect<void>)
    expect(await readWorldBlock(harness.world, { x: 6, y: 200, z: 7 })).toEqual({ _tag: 'Block', block: blockIdOf('lava') })
    const context = {
      state: {
        redstoneDirty: dirty, previousSecs: createMutableState(undefined), simulationElapsedSecs: createMutableState(0),
        inventoryOpen: createMutableState(true), tradeOpen: createMutableState(false), brewingOpen: createMutableState(false),
        vehicleControls: createMutableState({ throttle: 0, steering: 0 }), nativeInputQueue: createMutableState(EMPTY_NATIVE_INPUT_QUEUE),
      },
      firstFrameSecs: 0.05, clampDelta: DeltaTimeSecs,
      paused: () => false, travelling: () => false, multiplayer: undefined,
      syncRedstoneSnapshot: () => { Effect.runSync(harness.runtime.syncRedstoneSnapshot(harness.dimensionContext)); dirty.set(false) },
      refreshWatchedParts: () => Effect.runSync(harness.runtime.refreshWatchedParts(harness.dimensionContext)),
      playerIsDead: () => false, syncTouchControls: () => {}, overlayOpen: () => false,
      inputApi: { wasActionJustTriggered: () => Effect.succeed(false), isActionActive: () => Effect.succeed(false) },
      resetPrimaryAttackGesture: () => {}, bowInteractionLocked: () => false,
    } as unknown as H5aFrameInputContext
    const input = { sequence: INITIAL_INPUT_SEQUENCE, bindings: defaultBindings(), pressed: new Set(), justPressed: new Set(), wheelSteps: 0 } as unknown as InputSnapshot
    runTickFrameInput(context, MonotonicTimeSecs(1), input)
    expect((await tickRedstone(harness)).darkened).toContain('7,200,6')
    await close()
  } finally {
    await harness.close()
  }
})

it('does not notify redstone when a fluid block commit fails', async () => {
  const harness = await makeRuntimeHarness()
  try {
    await placeBlocks(harness, [
      [{ x: 6, y: 200, z: 7 }, 'redstone_torch'],
      [{ x: 6, y: 200, z: 8 }, 'lava'],
      [{ x: 6, y: 199, z: 8 }, 'stone'],
    ])
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('fluid-failure-test'),
      owners: gameplayOwnerRegistrations(),
      chunkStores: { forDimension: () => harness.world.worldgenChunkStore },
    }))
    let attempts = 0
    const failingCoordinator = {
      ...coordinator,
      commit: (request: Parameters<typeof coordinator.commit>[0]) => {
        attempts += 1
        return Effect.fail(new WorldRevisionConflict({ expected: request.expectedRevision, actual: request.expectedRevision }))
      },
    }
    const state = await Effect.runPromise(makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }))
    const notify = vi.fn()
    const stage = gameplayStagesWithFluidNotification(
      (commit) => gameplayStages(state, harness.world.worldgenChunkStore, harness.world.entities, undefined, undefined, undefined as never, undefined, {}, commit),
      { coordinator: failingCoordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID },
      harness.world.worldgenChunkStore,
      notify,
    ).find((candidate) => candidate.id === 'gameplay:fluids')!
    await Effect.runPromise(Ref.set(state.fluidFrontier, [{ key: blockPositionKeyOf(blockPosition(6, 200, 8)), kind: 'lava' }]))
    for (let tick = 0; tick < 30; tick += 1) await Effect.runPromise(stage.run(0.05 as never) as Effect.Effect<void>)
    expect(attempts).toBeGreaterThan(0)
    expect(notify).not.toHaveBeenCalled()
    expect(await readWorldBlock(harness.world, { x: 6, y: 200, z: 7 })).toEqual({ _tag: 'Block', block: blockIdOf('redstone_torch') })
  } finally {
    await harness.close()
  }
})

it('does not rescan redstone when fluid spreads through air', async () => {
  const harness = await makeRuntimeHarness()
  try {
    await placeBlocks(harness, [
      [{ x: 6, y: 200, z: 8 }, 'lava'],
      [{ x: 6, y: 199, z: 8 }, 'stone'],
    ])
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('fluid-air-test'),
      owners: gameplayOwnerRegistrations(),
      chunkStores: { forDimension: () => harness.world.worldgenChunkStore },
    }))
    const state = await Effect.runPromise(makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }))
    const notify = vi.fn()
    const { stage, close } = await registeredFluidStage(harness, coordinator, state, notify)
    await Effect.runPromise(Ref.set(state.fluidFrontier, [{ key: blockPositionKeyOf(blockPosition(6, 200, 8)), kind: 'lava' }]))
    for (let tick = 0; tick < 30; tick += 1) await Effect.runPromise(stage.run(0.05 as never) as Effect.Effect<void>)
    expect(await readWorldBlock(harness.world, { x: 6, y: 200, z: 7 })).toEqual({ _tag: 'Block', block: blockIdOf('lava') })
    expect(notify).not.toHaveBeenCalled()
    await close()
  } finally {
    await harness.close()
  }
})

const placeWallTorch = async (harness: Harness, { x, y, z }: RedstoneBlockPosition, facing: 'north' | 'south' | 'west' | 'east', lit = true) => {
  for (const store of [harness.world.worldgenChunkStore, harness.world.chunkStore]) {
    await Effect.runPromise(store.setBlock(blockPosition(x, y, z), blockIdOf('redstone_wall_torch'), { facing, lit }))
  }
}

const setLever = (harness: Harness, position: RedstoneBlockPosition, active: boolean) => {
  const { leverKeyOf, leverStates } = harness.runtimeContext
  leverStates.set(leverKeyOf({ dimension: harness.dimension, position }), { dimension: 'overworld', position, active })
}

const pistonCell = (piston: BlockPosition, facing: PistonFacing, distance: number) =>
  pistonPositionAt(piston, facing, Schema.decodeUnknownSync(PistonBlockOffsetSchema)(distance))

// Preserve the pre-port commit's exact write order as the reference behavior.
const commitPistonSequentially = (store: ChunkStoreApi, plan: PistonMovementPlan) => Effect.gen(function* () {
  const head = pistonCell(plan.piston, plan.facing, 1)
  if (plan.toState === 'retracted') yield* store.setBlock(head, blockIdOf('air'))
  for (const move of plan.moves) {
    yield* store.setBlock(move.to, BlockId(Number(move.block)))
    yield* store.setBlock(move.from, blockIdOf('air'))
  }
  if (plan.toState === 'extended') yield* store.setBlock(head, blockIdOf('piston_head'))
})

const pistonFacings: ReadonlyArray<PistonFacing> = ['down', 'east', 'north', 'south', 'up', 'west']
const pistonCases = pistonFacings.flatMap((facing) => (['normal', 'sticky'] as const).flatMap((kind) => [
  ...Array.from({ length: 14 }, (_, length) => ({ facing, kind, length, retract: false, pulled: 'air' as const })),
  ...(['air', 'stone', 'redstone_wire', 'bedrock'] as const).map((pulled) => ({ facing, kind, length: 0, retract: true, pulled })),
]))

describe('redstone container runtime', () => {
  it('scans resident chunks without copying their snapshots', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const store = harness.dimensionContext.worldgenChunkStore
      const snapshot = vi.fn(store.snapshot)
      const dimensionContext = { ...harness.dimensionContext, worldgenChunkStore: { ...store, snapshot } }
      Effect.runSync(harness.runtime.syncRedstoneSnapshot(dimensionContext))
      expect(snapshot).not.toHaveBeenCalled()
    } finally {
      await harness.close()
    }
  })

  it('does not look up block IDs for every cell of an empty resident chunk', async () => {
    const harness = await makeRuntimeHarness()
    blockLookup.calls = 0
    blockLookup.enabled = true
    try {
      Effect.runSync(harness.runtime.syncRedstoneSnapshot(harness.dimensionContext))
      expect(blockLookup.calls).toBeLessThan(1_000)
    } finally {
      blockLookup.enabled = false
      await harness.close()
    }
  })

  it.each(pistonCases)('piston batch equals sequential writes: $facing $kind retract=$retract length=$length pulled=$pulled', async ({ facing, kind, length, retract, pulled }) => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const positions = Array.from({ length: 15 }, (_, distance) => pistonCell(piston, facing, distance))
      const reference = await Effect.runPromise(makeChunkStore(allAirChunkSource, ChunkCapacity(16)))
      const chunkKeys = new Set<string>()
      for (const position of positions) {
        const cx = Math.floor(position.x / 16)
        const cz = Math.floor(position.z / 16)
        const key = `${String(cx)}:${String(cz)}`
        if (chunkKeys.has(key)) continue
        chunkKeys.add(key)
        const coord = kernelChunkCoord(ChunkAxis(cx), ChunkAxis(cz))
        await Effect.runPromise(harness.world.worldgenChunkStore.load(coord))
        await Effect.runPromise(reference.load(coord))
      }
      for (const [distance, position] of positions.entries()) {
        const type: BlockType = distance === 0 ? 'piston'
          : retract ? distance === 1 ? 'piston_head' : distance === 2 ? pulled : 'air'
            : distance <= length ? distance % 3 === 1 ? 'stone' : distance % 3 === 2 ? 'dirt' : 'redstone_wire' : 'air'
        await Effect.runPromise(harness.world.chunkStore.setBlock(position, blockIdOf(type)))
        await Effect.runPromise(reference.setBlock(position, blockIdOf(type)))
      }
      const transition: PoweredPistonTransition = {
        dimension: harness.dimension, piston, facing, kind,
        state: retract ? 'extended' : 'retracted', powered: !retract,
      }
      const outcome = planPistonTransition(transition, {
        read: (position) => {
          const reading = Effect.runSync(reference.getBlock(position))
          if (reading._tag !== 'Block') return { kind: 'missing' }
          return reading.block === blockIdOf('air') ? { kind: 'empty' } : { kind: 'block', block: String(reading.block) }
        },
      }, { pistonImmovable: (block) => capabilityOfBlockId(BlockId(Number(block)), 'pistonImmovable') })
      const beforeWorldRevision = Effect.runSync(harness.coordinator.revision)
      const beforeDimensionRevision = Effect.runSync(harness.coordinator.dimensionRevision(harness.dimension))
      if (!retract && length === 13) {
        expect(outcome).toMatchObject({ kind: 'refused', refusal: { reason: 'too-long' } })
      } else {
        expect(outcome.kind).toBe('move')
        if (outcome.kind !== 'move') throw new Error('fixture did not produce a piston movement')
        expect(outcome.plan.moves).toHaveLength(retract ? kind === 'sticky' && pulled !== 'air' && pulled !== 'bedrock' ? 1 : 0 : length)
        await Effect.runPromise(commitPistonSequentially(reference, outcome.plan))
      }

      harness.runtime.applyPoweredPistonTransition(transition)

      const committed = retract || length < 13
      expect(harness.batches).toHaveLength(committed ? 1 : 0)
      for (const batch of harness.batches) {
        expect(new Set(batch.edits.map(({ position }) => `${String(position.x)}:${String(position.y)}:${String(position.z)}`)).size).toBe(batch.edits.length)
        expect(batch.expectedWorldRevision).toBe(beforeWorldRevision)
        expect(batch.expectedDimensionRevision).toBe(beforeDimensionRevision)
      }
      expect(Effect.runSync(harness.coordinator.revision)).toBe(beforeWorldRevision + Number(committed))
      expect(Effect.runSync(harness.coordinator.dimensionRevision(harness.dimension))).toBe(beforeDimensionRevision + Number(committed))
      for (const position of positions) {
        expect(await readWorldBlock(harness.world, position)).toEqual(await Effect.runPromise(reference.getBlock(position)))
      }
      expect(harness.sessionDirtyCalls()).toBe(Number(committed))
      expect(harness.redstoneDirty).toEqual(committed ? [true] : [])
    } finally {
      await harness.close()
    }
  })

  it('preserves a typed port conflict and makes no piston writes or retry', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = blockPosition(8, 64, 7)
      const destination = blockPosition(8, 64, 6)
      const concurrentPosition = blockPosition(9, 64, 8)
      await Effect.runPromise(harness.world.chunkStore.setBlock(piston, blockIdOf('piston')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(source, blockIdOf('stone')))
      const failures: Array<Effect.Error<ReturnType<typeof harness.port.applyBatch>>> = []
      let calls = 0
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        writeBlocks: (dimension, edits) => Effect.gen(function* () {
          calls += 1
          const staleBatch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
            world: harness.coordinator.worldId,
            expectedWorldRevision: yield* harness.coordinator.revision,
            dimension,
            expectedDimensionRevision: yield* harness.coordinator.dimensionRevision(dimension),
            edits,
          })
          yield* harness.runtimeContext.writeBlocks(dimension, [{ position: concurrentPosition, block: blockIdOf('dirt') }])
          return yield* harness.port.applyBatch(staleBatch).pipe(Effect.tapError((failure) => Effect.sync(() => failures.push(failure))), Effect.asVoid)
        }),
      })
      expect(() => runtime.applyPoweredPistonTransition({
        dimension: harness.dimension, piston, facing: 'north', kind: 'normal', state: 'retracted', powered: true,
      })).toThrow()
      expect(failures).toHaveLength(1)
      expect(failures[0]).toMatchObject({
        _tag: 'WorldWriteConflict', expectedWorldRevision: 0, currentWorldRevision: 1,
        expectedDimensionRevision: 0, currentDimensionRevision: 1,
      })
      expect(calls).toBe(1)
      expect(await readWorldBlock(harness.world, piston)).toEqual({ _tag: 'Block', block: blockIdOf('piston') })
      expect(await readWorldBlock(harness.world, source)).toEqual({ _tag: 'Block', block: blockIdOf('stone') })
      expect(await readWorldBlock(harness.world, destination)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
      expect(await readWorldBlock(harness.world, concurrentPosition)).toEqual({ _tag: 'Block', block: blockIdOf('dirt') })
      expect(Effect.runSync(harness.coordinator.dimensionRevision(harness.dimension))).toBe(1)
      expect(harness.sessionDirtyCalls()).toBe(0)
      expect(harness.redstoneDirty).toEqual([])
    } finally {
      await harness.close()
    }
  })

  it('maps storage blocks to their container kinds', () => {
    expect(containerKindForStorageBlock('chest')).toBe('chest')
    expect(containerKindForStorageBlock('shulker_box')).toBe('shulker_box')
    expect(containerKindForStorageBlock('dispenser')).toBe('dispenser')
    expect(containerKindForStorageBlock('dropper')).toBe('dropper')
    expect(containerKindForStorageBlock('hopper')).toBe('hopper')
    expect(containerKindForStorageBlock('furnace')).toBeUndefined()
    expect(containerKindForStorageBlock('brewing_stand')).toBeUndefined()
    expect(containerKindForStorageBlock('stone')).toBeUndefined()
  })

  it('keeps the supported chest slot counts and defaults other sizes to 27', () => {
    expect(chestStorageSlotCount(5)).toBe(5)
    expect(chestStorageSlotCount(9)).toBe(9)
    expect(chestStorageSlotCount(undefined)).toBe(27)
    expect(chestStorageSlotCount(54)).toBe(27)
  })

  it('moves one item from the first occupied slot and transfers metadata in order', () => {
    const stack = itemStack('dirt', 1)
    const containers = new Map<string, { readonly slots: Array<ItemStack | null> }>([
      ['hopper', { slots: [null, stack] }],
      ['chest', { slots: [null] }],
    ])
    const events: Array<string> = []
    const operations: ContainerTransferOperations = {
      snapshot: (containerId) => {
        events.push(`snapshot:${containerId}`)
        return containers.get(containerId) ?? null
      },
      move: (input) => {
        events.push([
          'move',
          input.sourceContainerId,
          String(input.sourceSlot),
          input.destinationContainerId,
          String(input.destinationSlot),
          String(input.count),
        ].join(':'))
        const source = containers.get(input.sourceContainerId)
        const destination = containers.get(input.destinationContainerId)
        if (source === undefined || destination === undefined) return { _tag: 'MissingContainer' }
        const moved = source.slots[input.sourceSlot]
        if (moved == null) return { _tag: 'EmptySource' }
        source.slots[input.sourceSlot] = null
        destination.slots[input.destinationSlot] = moved
        return { _tag: 'Moved' }
      },
      metadataKey: (containerId, slot) => `container:${containerId}:${String(slot)}`,
      copyMetadata: (source, destination) => events.push(`copy:${source}:${destination}`),
      deleteMetadata: (key) => events.push(`delete:${key}`),
      markSessionDirty: () => events.push('dirty'),
      sameMetadata: () => true,
    }

    expect(transferOneContainerItem('hopper', 'chest', operations)).toBe(true)
    expect(containers.get('chest')?.slots).toEqual([stack])
    expect(events).toEqual([
      'snapshot:hopper',
      'snapshot:chest',
      'move:hopper:1:chest:0:1',
      'copy:container:hopper:1:container:chest:0',
      'snapshot:hopper',
      'delete:container:hopper:1',
      'dirty',
    ])
  })

  it('does not update metadata or dirty the session when a container move fails', () => {
    const stack = itemStack('dirt', 1)
    const events: Array<string> = []
    const operations: ContainerTransferOperations = {
      snapshot: (containerId) => ({ slots: containerId === 'hopper' ? [stack] : [null] }),
      move: () => {
        events.push('move')
        return { _tag: 'Rejected' }
      },
      metadataKey: (containerId, slot) => `${containerId}:${String(slot)}`,
      copyMetadata: () => events.push('copy'),
      deleteMetadata: () => events.push('delete'),
      markSessionDirty: () => events.push('dirty'),
      sameMetadata: () => true,
    }

    expect(transferOneContainerItem('hopper', 'chest', operations)).toBe(false)
    expect(events).toEqual(['move'])
  })

  it.each([
    { name: 'tops up a matching stack', target: [itemStack('stone', 64), itemStack('dirt', 63)], same: true, slot: 1 },
    { name: 'skips a full stack', target: [itemStack('dirt', 64), null], same: true, slot: 1 },
    { name: 'keeps items with other metadata apart', target: [itemStack('dirt', 1), null], same: false, slot: 1 },
    { name: 'finds no room', target: [itemStack('dirt', 64), itemStack('stone', 1)], same: true, slot: undefined },
  ])('$name when moving one item', ({ target, same, slot }) => {
    const movedTo: Array<number> = []
    expect(transferOneContainerItem('hopper', 'chest', {
      snapshot: (containerId) => ({ slots: containerId === 'hopper' ? [itemStack('dirt', 2)] : target }),
      move: (input) => { movedTo.push(input.destinationSlot); return { _tag: 'Moved' } },
      metadataKey: (containerId, index) => `${containerId}:${String(index)}`,
      copyMetadata: () => {},
      deleteMetadata: () => {},
      markSessionDirty: () => {},
      sameMetadata: () => same,
    })).toBe(slot !== undefined)
    expect(movedTo).toEqual(slot === undefined ? [] : [slot])
  })


  it('moves a later stack when the first one has no room', () => {
    const moves: Array<readonly [number, number]> = []
    expect(transferOneContainerItem('hopper', 'chest', {
      snapshot: (containerId) => ({ slots: containerId === 'hopper' ? [itemStack('stone', 1), itemStack('dirt', 1)] : [itemStack('dirt', 3)] }),
      move: (input) => { moves.push([input.sourceSlot, input.destinationSlot]); return { _tag: 'Moved' } },
      metadataKey: (containerId, index) => `${containerId}:${String(index)}`,
      copyMetadata: () => {},
      deleteMetadata: () => {},
      markSessionDirty: () => {},
      sameMetadata: () => true,
    })).toBe(true)
    expect(moves).toEqual([[1, 0]])
  })

  it('pushes below before it pulls from above, both in one cycle', () => {
    const positions: Array<RedstoneBlockPosition> = []
    const transfers: Array<[string, string]> = []
    const operations: HopperTransferOperations = {
      isMultiplayer: () => false,
      resolveContainerId: (_dimension, position) => {
        positions.push(position)
        if (position.y === 64) return 'hopper'
        if (position.y === 63) return 'below'
        return 'above'
      },
      moveOneContainerItem: (source, destination) => {
        transfers.push([source, destination])
        return true
      },
      collectItemAbove: () => {
        transfers.push(['world', 'hopper'])
        return Effect.succeed(true)
      },
    }

    expect(Effect.runSync(transferHopperItem('overworld', { x: 1, y: 64, z: 2 }, operations))).toBe(true)

    expect(positions.map(({ y }) => y)).toEqual([64, 63, 65])
    expect(transfers).toEqual([['hopper', 'below'], ['above', 'hopper']])
  })

  it('falls back from a failed lower transfer to the container above', () => {
    const positions: Array<RedstoneBlockPosition> = []
    const transfers: Array<[string, string]> = []
    const operations: HopperTransferOperations = {
      isMultiplayer: () => false,
      resolveContainerId: (_dimension, position) => {
        positions.push(position)
        if (position.y === 64) return 'hopper'
        if (position.y === 63) return 'below'
        return 'above'
      },
      moveOneContainerItem: (source, destination) => {
        transfers.push([source, destination])
        return false
      },
      collectItemAbove: () => {
        transfers.push(['world', 'hopper'])
        return Effect.succeed(true)
      },
    }

    expect(Effect.runSync(transferHopperItem('overworld', { x: 1, y: 64, z: 2 }, operations))).toBe(false)

    expect(positions.map(({ y }) => y)).toEqual([64, 63, 65])
    expect(transfers).toEqual([['hopper', 'below'], ['above', 'hopper']])
  })

  it('does not inspect containers for multiplayer hopper events', () => {
    const events: Array<string> = []
    const operations: HopperTransferOperations = {
      isMultiplayer: () => true,
      resolveContainerId: () => {
        events.push('resolve')
        return 'hopper'
      },
      moveOneContainerItem: () => {
        events.push('move')
        return true
      },
      collectItemAbove: () => {
        events.push('collect')
        return Effect.succeed(true)
      },
    }

    Effect.runSync(transferHopperItem('overworld', { x: 1, y: 64, z: 2 }, operations))

    expect(events).toEqual([])
  })

  for (const sourceState of ['missing', 'empty', 'one', 'two'] as const) {
    for (const destinationState of ['missing', 'full', 'empty'] as const) {
      it.each([false, true])(`transfer ${sourceState} to ${destinationState}, accepted=%s`, (accepted) => {
        const source = sourceState === 'missing' ? null : {
          slots: [sourceState === 'empty' ? null : itemStack('dirt', sourceState === 'one' ? 1 : 2)],
        }
        const destination = destinationState === 'missing' ? null : {
          slots: [destinationState === 'full' ? itemStack('stone', 64) : null],
        }
        const events: Array<string> = []
        const canMove = (sourceState === 'one' || sourceState === 'two') && destinationState === 'empty'
        const moved = transferOneContainerItem('source', 'destination', {
          snapshot: (id) => id === 'source' ? source : destination,
          move: () => {
            events.push('move')
            if (!accepted) return { _tag: 'Rejected' }
            if (source !== null && destination !== null) {
              source.slots[0] = sourceState === 'one' ? null : itemStack('dirt', 1)
              destination.slots[0] = itemStack('dirt', 1)
            }
            return { _tag: 'Moved' }
          },
          metadataKey: (id, slot) => `${id}:${String(slot)}`,
          copyMetadata: (from, to) => events.push(`copy:${from}:${to}`),
          deleteMetadata: (key) => events.push(`delete:${key}`),
          markSessionDirty: () => events.push('dirty'),
          sameMetadata: () => true,
        })
        expect(moved).toBe(canMove && accepted)
        expect(events).toEqual(!canMove ? [] : !accepted ? ['move'] : [
          'move', 'copy:source:0:destination:0',
          ...(sourceState === 'one' ? ['delete:source:0'] : []), 'dirty',
        ])
        if (canMove && accepted) expect(destination?.slots[0]).toEqual(itemStack('dirt', 1))
      })
    }
  }

  const hopperCases: ReadonlyArray<{
    readonly name: string
    readonly multiplayer: boolean
    readonly containers: ReadonlyArray<readonly [number, string]>
    readonly moves: ReadonlyArray<readonly [string, boolean]>
    readonly expected: ReadonlyArray<string>
  }> = [
    { name: 'multiplayer', multiplayer: true, containers: [[64, 'hopper']], moves: [], expected: [] },
    { name: 'hopper missing', multiplayer: false, containers: [], moves: [], expected: ['resolve:64'] },
    {
      name: 'output below succeeds', multiplayer: false,
      containers: [[64, 'hopper'], [63, 'below'], [65, 'above']], moves: [['hopper:below', true]],
      expected: ['resolve:64', 'resolve:63', 'move:hopper:below', 'resolve:65', 'move:above:hopper'],
    },
    {
      name: 'output fails and input above succeeds', multiplayer: false,
      containers: [[64, 'hopper'], [63, 'below'], [65, 'above']], moves: [['hopper:below', false], ['above:hopper', true]],
      expected: ['resolve:64', 'resolve:63', 'move:hopper:below', 'resolve:65', 'move:above:hopper'],
    },
    {
      name: 'both transfers fail', multiplayer: false,
      containers: [[64, 'hopper'], [63, 'below'], [65, 'above']], moves: [['hopper:below', false], ['above:hopper', false]],
      expected: ['resolve:64', 'resolve:63', 'move:hopper:below', 'resolve:65', 'move:above:hopper'],
    },
    {
      name: 'no output and input above succeeds', multiplayer: false,
      containers: [[64, 'hopper'], [65, 'above']], moves: [['above:hopper', true]],
      expected: ['resolve:64', 'resolve:63', 'resolve:65', 'move:above:hopper'],
    },
    {
      name: 'no adjacent containers', multiplayer: false,
      containers: [[64, 'hopper']], moves: [],
      expected: ['resolve:64', 'resolve:63', 'resolve:65', 'collect:64:hopper'],
    },
  ]
  it.each(hopperCases)('hopper routing: $name', ({ multiplayer, containers, moves, expected }) => {
    const containerAtY = new Map(containers)
    const moveResults = new Map(moves)
    const events: Array<string> = []
    Effect.runSync(transferHopperItem('overworld', { x: 1, y: 64, z: 2 }, {
      isMultiplayer: () => multiplayer,
      resolveContainerId: (_dimension, position) => {
        events.push(`resolve:${String(position.y)}`)
        return containerAtY.get(position.y)
      },
      moveOneContainerItem: (from, to) => {
        const transfer = `${from}:${to}`
        events.push(`move:${transfer}`)
        return moveResults.get(transfer) ?? false
      },
      collectItemAbove: (_dimension, position, hopperId) => {
        events.push(`collect:${String(position.y)}:${hopperId}`)
        return Effect.succeed(false)
      },
    }))
    expect(events).toEqual(expected)
  })

  it('installs the redstone components found in resident chunks', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const wire = { x: 8, y: 64, z: 8 }
      const lamp = { x: 8, y: 64, z: 9 }
      const blocks = [
        [wire, blockIdOf('redstone_wire')],
        [lamp, blockIdOf('redstone_lamp')],
      ] as const
      for (const [position, block] of blocks) {
        const blockPos = blockPosition(position.x, position.y, position.z)
        await Effect.runPromise(harness.world.worldgenChunkStore.setBlock(blockPos, block))
        await Effect.runPromise(harness.world.chunkStore.setBlock(blockPos, block))
      }

      const realRuntime = harness.runtimeContext.redstoneRuntime
      const installedSnapshots: Array<RedstoneWorldSnapshot> = []
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        redstoneRuntime: {
          ...realRuntime,
          syncSnapshot: (snapshot) => {
            installedSnapshots.push(snapshot)
            return realRuntime.syncSnapshot(snapshot)
          },
        },
      })

      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))

      expect(installedSnapshots).toHaveLength(1)
      expect(installedSnapshots[0]).toMatchObject({
        dimension: harness.dimension,
        components: expect.arrayContaining([
          { position: wire, kind: 'wire' },
          { position: lamp, kind: 'lamp' },
        ]),
      })
      expect(harness.redstoneDirty).toEqual([false])
    } finally {
      await harness.close()
    }
  })

  it('publishes the watched block for observers on every sync', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const observer = { x: 8, y: 64, z: 8 }
      const watched = { x: 8, y: 64, z: 9 }
      const blocks = [
        [observer, blockIdOf('observer')],
        [watched, blockIdOf('stone')],
      ] as const
      for (const [position, block] of blocks) {
        const blockPos = blockPosition(position.x, position.y, position.z)
        await Effect.runPromise(harness.world.worldgenChunkStore.setBlock(blockPos, block))
        await Effect.runPromise(harness.world.chunkStore.setBlock(blockPos, block))
      }

      const realRuntime = harness.runtimeContext.redstoneRuntime
      const installedSnapshots: Array<RedstoneWorldSnapshot> = []
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        redstoneRuntime: {
          ...realRuntime,
          syncSnapshot: (snapshot) => {
            installedSnapshots.push(snapshot)
            return realRuntime.syncSnapshot(snapshot)
          },
        },
      })

      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
      expect(installedSnapshots[0]?.components.find((entry) => entry.kind === 'observer')?.observedBlock)
        .toBe(String(blockIdOf('stone')))

      const watchedPos = blockPosition(watched.x, watched.y, watched.z)
      await Effect.runPromise(harness.world.worldgenChunkStore.setBlock(watchedPos, blockIdOf('dirt')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(watchedPos, blockIdOf('dirt')))
      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
      expect(installedSnapshots[1]?.components.find((entry) => entry.kind === 'observer')?.observedBlock)
        .toBe(String(blockIdOf('dirt')))
    } finally {
      await harness.close()
    }
  })

  it.each((['compare', 'subtract'] as const).flatMap((mode) =>
    (['missing', 'empty', 'occupied'] as const).map((state) => ({ mode, state })),
  ))('comparator $mode reads $state storage without changing inventory', async ({ mode, state }) => {
    const harness = await makeRuntimeHarness()
    try {
      const comparator = blockPosition(8, 64, 8)
      await Effect.runPromise(harness.world.worldgenChunkStore.setBlock(comparator, blockIdOf('comparator'), { facing: 'north', powered: false, mode }))
      const id = containerIdAt(harness.dimension, { x: 8, y: 64, z: 9 })
      if (state !== 'missing') await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id, kind: 'hopper', slots: [state === 'empty' ? null : { ...itemStack('dirt', 32), durability: null }, null, null, null, null] }],
      }))
      const snapshots: Array<RedstoneWorldSnapshot> = []
      const realRuntime = harness.runtimeContext.redstoneRuntime
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        redstoneRuntime: { ...realRuntime, syncSnapshot: (snapshot) => { snapshots.push(snapshot); return realRuntime.syncSnapshot(snapshot) } },
      })
      const before = await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)
      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
      const component = snapshots[0]?.components.find((entry) => entry.kind === 'comparator')
      expect(component?.mode).toBe(mode)
      expect(component?.containerSlots).toEqual(state === 'missing' ? undefined : [
        { count: state === 'empty' ? 0 : 32, maxStack: 64 },
        ...Array.from({ length: 4 }, () => ({ count: 0, maxStack: 64 })),
      ])
      expect(await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)).toEqual(before)
      expect(harness.sessionDirtyCalls()).toBe(0)
    } finally {
      await harness.close()
    }
  })

  describe('a comparator beside a container', () => {
    const chest = { x: 8, y: 64, z: 9 }
    const hopper = { x: 8, y: 65, z: 9 }
    const lamp = { x: 8, y: 64, z: 7 }
    const lampCell = `${lamp.x},${lamp.y},${lamp.z}`
    const dirt = (count: number) => ({ ...itemStack('dirt', count), durability: null })

    const makeCircuit = async (stored: { readonly chest: number; readonly hopper: number }) => {
      const harness = await makeRuntimeHarness()
      await placeBlocks(harness, [
        [{ x: 8, y: 64, z: 8 }, 'comparator'],
        [chest, 'chest'],
        [hopper, 'hopper'],
        [lamp, 'redstone_lamp'],
      ])
      const slotsOf = (kind: 'chest' | 'hopper') => Array.from(
        { length: containerCapacity(kind) },
        (_, slot) => slot === 0 && stored[kind] > 0 ? dirt(stored[kind]) : null,
      )
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [
          { id: containerIdAt(harness.dimension, chest), kind: 'chest', slots: slotsOf('chest') },
          { id: containerIdAt(harness.dimension, hopper), kind: 'hopper', slots: slotsOf('hopper') },
        ],
      }))
      // The host rescans when asked to, and otherwise re-reads the watched parts.
      const frame = async () => {
        if (harness.redstoneDirty.at(-1) !== false) Effect.runSync(harness.runtime.syncRedstoneSnapshot(harness.dimensionContext))
        else Effect.runSync(harness.runtime.refreshWatchedParts(harness.dimensionContext))
        return tickRedstone(harness)
      }
      return { harness, frame }
    }

    it('follows items a hopper moves into it', async () => {
      const { harness, frame } = await makeCircuit({ chest: 0, hopper: 1 })
      try {
        expect((await frame()).lit).toEqual([])
        Effect.runSync(harness.runtime.applyHopperTransfer(harness.dimension, hopper, { elapsedRedstoneTicks: NonNegativeTickCount(1), powered: false }))
        expect((await frame()).lit).toEqual([lampCell])
      } finally {
        await harness.close()
      }
    })

    it('follows items the player puts in and takes out', async () => {
      const { harness, frame } = await makeCircuit({ chest: 0, hopper: 0 })
      const move = (direction: 'PlayerToContainer' | 'ContainerToPlayer') =>
        Effect.runPromise(harness.world.inventory.transferContainerItem({
          direction, containerId: containerIdAt(harness.dimension, chest), playerSlot: 0, containerSlot: 0, count: 1,
        }))
      try {
        await Effect.runPromise(harness.world.inventory.add('dirt', 1))
        expect((await frame()).lit).toEqual([])
        expect((await move('PlayerToContainer'))._tag).toBe('Transferred')
        expect((await frame()).lit).toEqual([lampCell])
        expect((await move('ContainerToPlayer'))._tag).toBe('Transferred')
        expect((await frame()).darkened).toEqual([lampCell])
      } finally {
        await harness.close()
      }
    })

    it.each(['dispenser', 'dropper'] as const)('follows items a %s ejects', async (kind) => {
      const { harness, frame } = await makeCircuit({ chest: 0, hopper: 0 })
      try {
        await placeBlocks(harness, [[chest, kind]])
        await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
          version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
          containers: [{
            id: containerIdAt(harness.dimension, chest),
            kind,
            slots: [dirt(1), ...Array.from({ length: containerCapacity(kind) - 1 }, () => null)],
          }],
        }))
        expect((await frame()).lit).toEqual([lampCell])
        const eject = kind === 'dispenser' ? harness.runtime.applyDispenserTrigger : harness.runtime.applyDropperTrigger
        Effect.runSync(eject(harness.dimension, chest))
        expect((await frame()).darkened).toEqual([lampCell])
      } finally {
        await harness.close()
      }
    })

    it('goes dark when the container is broken and its items spill', async () => {
      const { harness, frame } = await makeCircuit({ chest: 1, hopper: 0 })
      try {
        expect((await frame()).lit).toEqual([lampCell])
        await placeBlocks(harness, [[chest, 'air']])
        expect(Effect.runSync(harness.world.inventory.drainContainer(containerIdAt(harness.dimension, chest)))._tag).toBe('Drained')
        expect((await frame()).darkened).toEqual([lampCell])
      } finally {
        await harness.close()
      }
    })
  })

  it('wires hopper transfers to world inventory and metadata operations', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const source = 'hopper'
      const destination = 'chest'
      await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(8, 64, 8), blockIdOf(source)))
      await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(8, 63, 8), blockIdOf(destination)))
      const sourceId = containerIdAt(harness.dimension, { x: 8, y: 64, z: 8 })
      const destinationId = containerIdAt(harness.dimension, { x: 8, y: 63, z: 8 })
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [
          { id: sourceId, kind: source, slots: [{ ...itemStack('dirt', 2), durability: null }, ...Array.from({ length: containerCapacity(source) - 1 }, () => null)] },
          { id: destinationId, kind: destination, slots: Array.from({ length: containerCapacity(destination) }, () => null) },
        ],
      }))
      const events: Array<string> = []
      let markSessionDirty = (): void => {}
      const runtime = makeHostRedstoneContainerRuntime({
        ...harness.runtimeContext,
        copyItemMetadata: () => events.push('copy'),
        deleteItemMetadata: () => events.push('delete'),
      }, () => markSessionDirty)
      markSessionDirty = () => { events.push('dirty') }
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, { x: 8, y: 64, z: 8 }, { elapsedRedstoneTicks: NonNegativeTickCount(1), powered: false }))
      const sourceSnapshot = await Effect.runPromise(harness.world.inventory.containerSnapshot(sourceId))
      const destinationSnapshot = await Effect.runPromise(harness.world.inventory.containerSnapshot(destinationId))
      expect(sourceSnapshot?.kind).toBe(source)
      expect(destinationSnapshot?.kind).toBe(destination)
      expect(sourceSnapshot?.slots[0]).toEqual({ ...itemStack('dirt', 1), durability: null })
      expect(destinationSnapshot?.slots[0]).toEqual({ ...itemStack('dirt', 1), durability: null })
      expect(events).toEqual(['copy', 'dirty'])
    } finally {
      await harness.close()
    }
  })

  it('records whether a hopper is powered and which container is below it when it faces down', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const at = { x: 8, y: 64, z: 8 }
      const hopperId = containerIdAt(harness.dimension, at)
      const status = createContainerMachineStatus()
      const runtime = makeRedstoneContainerRuntime({ ...harness.runtimeContext, containerMachineStatus: status })

      runtime.observeHopper(harness.dimension, at, true)
      expect(status.hopper(hopperId)).toBeUndefined()

      await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(8, 64, 8), blockIdOf('hopper')))
      runtime.observeHopper(harness.dimension, at, true)
      expect(status.hopper(hopperId)).toEqual({ powered: true, target: null })

      await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(8, 63, 8), blockIdOf('chest')))
      runtime.observeHopper(harness.dimension, at, false)
      expect(status.hopper(hopperId)).toEqual({ powered: false, target: 'chest' })
    } finally {
      await harness.close()
    }
  })

  it.each(['dispenser', 'dropper'] as const)('records the released item for the screen of a %s only when it is a dispenser', async (kind) => {
    const harness = await makeRuntimeHarness()
    try {
      const at = { x: 8, y: 64, z: 8 }
      const id = containerIdAt(harness.dimension, at)
      await Effect.runPromise(harness.world.chunkStore.setBlock(blockPosition(8, 64, 8), blockIdOf(kind)))
      const status = createContainerMachineStatus()
      const runtime = makeRedstoneContainerRuntime({ ...harness.runtimeContext, containerMachineStatus: status })
      const trigger = kind === 'dispenser' ? runtime.applyDispenserTrigger : runtime.applyDropperTrigger

      Effect.runSync(trigger(harness.dimension, at))
      expect(status.dispensedItem(id)).toBeUndefined()

      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id, kind, slots: [{ ...itemStack('dirt', 1), durability: null }, ...Array.from({ length: 8 }, () => null)] }],
      }))
      Effect.runSync(trigger(harness.dimension, at))
      expect(status.dispensedItem(id)).toBe(kind === 'dispenser' ? 'dirt' : undefined)

      status.forgetDispensed(id)
      expect(status.dispensedItem(id)).toBeUndefined()
    } finally {
      await harness.close()
    }
  })

  it.each((['dispenser', 'dropper'] as const).flatMap((kind) =>
    (['multiplayer', 'missing-dimension', 'unreadable', 'wrong-block', 'empty', 'wrong-container'] as const).map((state) => ({ kind, state })),
  ))('$kind $state leaves stored items and entities unchanged', async ({ kind, state }) => {
    const harness = await makeRuntimeHarness()
    try {
      const position = { x: 8, y: state === 'unreadable' ? 300 : 64, z: 8 }
      const id = containerIdAt(harness.dimension, position)
      if (state !== 'unreadable') await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(position.x, position.y, position.z), blockIdOf(state === 'wrong-block' ? 'stone' : kind),
      ))
      const containerKind = state === 'wrong-container' ? 'chest' : kind
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id, kind: containerKind, slots: [state === 'empty' ? null : { ...itemStack('dirt', 2), durability: null }, ...Array.from({ length: containerCapacity(containerKind) - 1 }, () => null)] }],
      }))
      const before = await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        isMultiplayer: () => state === 'multiplayer',
        dimensionContexts: state === 'missing-dimension' ? new Map() : harness.runtimeContext.dimensionContexts,
      })
      if (kind === 'dispenser') Effect.runSync(runtime.applyDispenserTrigger(harness.dimension, position))
      else Effect.runSync(runtime.applyDropperTrigger(harness.dimension, position))
      expect(await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)).toEqual(before)
      expect((await Effect.runPromise(harness.world.entities.snapshot)).entities).toEqual([])
      expect(harness.runtimeContext.droppedItemMetadata.size).toBe(0)
      expect(harness.sessionDirtyCalls()).toBe(0)
    } finally {
      await harness.close()
    }
  })

  const dropCases = (['dispenser', 'dropper'] as const).flatMap((kind) =>
    [1, 2].flatMap((count) => [false, true].flatMap((named) => [false, true].map((enchanted) => ({ kind, count, named, enchanted })))),
  )
  it.each(dropCases)('$kind count=$count named=$named enchanted=$enchanted preserves dropped state', async ({ kind, count, named, enchanted }) => {
    const harness = await makeRuntimeHarness()
    try {
      const position = { x: 8, y: 64, z: 8 }
      const containerId = containerIdAt(harness.dimension, position)
      const customName = `Named ${kind} item`
      const enchantments = [{ id: 'sharpness' as const, level: EnchantmentLevel(1) }]
      const stackOf = (stackCount: number) => {
        const stack = itemStack('dirt', stackCount)
        return { ...(enchanted ? withEnchantments(stack, enchantments) : stack), durability: null }
      }
      const deleted: Array<string> = []
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        deleteItemMetadata: (key) => deleted.push(key),
      })
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(position.x, position.y, position.z),
        blockIdOf(kind),
      ))
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{
          id: containerId,
          kind,
          slots: [
            stackOf(count),
            ...Array.from({ length: 8 }, () => null),
          ],
        }],
      }))
      const metadataKey = harness.runtimeContext.containerMetadataKey(containerId, 0)
      if (named) harness.runtimeContext.customNames.set(metadataKey, customName)

      if (kind === 'dispenser') {
        Effect.runSync(runtime.applyDispenserTrigger(harness.dimension, position))
      } else {
        Effect.runSync(runtime.applyDropperTrigger(harness.dimension, position))
      }

      const container = await Effect.runPromise(harness.world.inventory.containerSnapshot(containerId))
      expect(container?.kind).toBe(kind)
      expect(container?.slots[0]).toEqual(count === 1 ? null : stackOf(1))
      expect(container?.slots.slice(1)).toEqual(Array.from({ length: 8 }, () => null))

      const roster = await Effect.runPromise(harness.world.entities.snapshot)
      expect(roster.entities).toHaveLength(1)
      const dropped = roster.entities[0]
      expect(dropped).toMatchObject({
        feetPosition: { x: 8.5, y: 64.5, z: 7.75 },
        behaviour: {
          _tag: 'DroppedItem',
          item: 'dirt',
          count: 1,
          ...(named ? { customName } : {}),
          ...(named || enchanted ? { eligibleFromFrame: 1 } : {}),
        },
      })
      expect(harness.runtimeContext.droppedItemMetadata.get(
        harness.runtimeContext.droppedItemMetadataKey(harness.dimension, String(dropped?.id)),
      )).toEqual({ ...(named ? { customName } : {}), ...(enchanted ? { enchantedItem: { item: 'dirt', durability: null, enchantments } } : {}) })
      if (!named && !enchanted && dropped?.behaviour?._tag === 'DroppedItem') {
        expect(dropped.behaviour.eligibleFromFrame).toBeUndefined()
      }
      expect(deleted).toEqual(count === 1 ? [metadataKey] : [])
      expect(harness.sessionDirtyCalls()).toBe(1)
    } finally {
      await harness.close()
    }
  })

  it.each(['dispenser', 'dropper'] as const)('%s keeps the effect of an ejected book', async (kind) => {
    const harness = await makeRuntimeHarness()
    try {
      const position = { x: 8, y: 64, z: 8 }
      const runtime = makeRedstoneContainerRuntime(harness.runtimeContext)
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(position.x, position.y, position.z),
        blockIdOf(kind),
      ))
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{
          id: containerIdAt(harness.dimension, position),
          kind,
          slots: [{ ...mendingBook(), durability: null }, ...Array.from({ length: 8 }, () => null)],
        }],
      }))

      if (kind === 'dispenser') Effect.runSync(runtime.applyDispenserTrigger(harness.dimension, position))
      else Effect.runSync(runtime.applyDropperTrigger(harness.dimension, position))

      const roster = await Effect.runPromise(harness.world.entities.snapshot)
      expect(roster.entities.map((entity) => entity.behaviour)).toMatchObject([
        { item: 'enchanted_book', itemComponents: { storedEnchantments: STORED_MENDING } },
      ])
    } finally {
      await harness.close()
    }
  })

  it.each([
    { kind: 'dispenser', item: 'arrow', fired: ['SpawnArrow:overworld:8,64,8:east'], dropped: [] },
    { kind: 'dispenser', item: 'tnt', fired: ['PrimeTnt:overworld:8,64,8:east'], dropped: [] },
    { kind: 'dropper', item: 'arrow', fired: [], dropped: ['arrow'] },
    { kind: 'dropper', item: 'tnt', fired: [], dropped: ['tnt'] },
  ] as const)('a $kind holding $item uses up one and either fires it or drops it', async ({ kind, item, fired, dropped }) => {
    const harness = await makeRuntimeHarness()
    try {
      const position = blockPosition(8, 64, 8)
      for (const store of [harness.world.worldgenChunkStore, harness.world.chunkStore]) {
        await Effect.runPromise(store.setBlock(position, blockIdOf(kind), { facing: 'east', triggered: false }))
      }
      const id = containerIdAt(harness.dimension, position)
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id, kind, slots: [null, { ...itemStack(item, 2), durability: null }, ...Array.from({ length: 7 }, () => null)] }],
      }))
      const actions: Array<string> = []
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        fireDispenser: (action, dimension, { x, y, z }, facing) => Effect.sync(() => {
          actions.push(`${action}:${dimension}:${String(x)},${String(y)},${String(z)}:${facing}`)
        }),
      })
      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
      Effect.runSync(kind === 'dispenser'
        ? runtime.applyDispenserTrigger(harness.dimension, position)
        : runtime.applyDropperTrigger(harness.dimension, position))

      expect(actions).toEqual(fired)
      expect((await Effect.runPromise(harness.world.inventory.containerSnapshot(id)))?.slots[1]).toMatchObject({ item, count: 1 })
      const { entities } = await Effect.runPromise(harness.world.entities.snapshot)
      expect(entities.map(({ behaviour }) => behaviour?._tag === 'DroppedItem' ? behaviour.item : undefined)).toEqual(dropped)
    } finally {
      await harness.close()
    }
  })

  it('extends a piston and commits the moved block and piston head to the world store', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = { x: 8, y: 64, z: 7 }
      const destination = { x: 8, y: 64, z: 6 }
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(piston.x, piston.y, piston.z),
        blockIdOf('piston'),
      ))
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(source.x, source.y, source.z),
        blockIdOf('stone'),
      ))

      const transition: PoweredPistonTransition = {
        dimension: harness.dimension,
        piston,
        facing: 'north',
        kind: 'normal',
        state: 'retracted',
        powered: true,
      }
      harness.runtime.applyPoweredPistonTransition(transition)

      expect(await readWorldBlock(harness.world, destination)).toEqual({
        _tag: 'Block',
        block: blockIdOf('stone'),
      })
      expect(await readWorldBlock(harness.world, source)).toEqual({
        _tag: 'Block',
        block: blockIdOf('piston_head'),
      })
      expect(harness.redstoneDirty).toEqual([true])
      expect(harness.sessionDirtyCalls()).toBe(1)
    } finally {
      await harness.close()
    }
  })

  it.each(['chest', 'shulker_box', 'dispenser', 'dropper', 'hopper'] as const)(
    'leaves the %s and its contents in place when a piston would move it',
    async (type) => {
      const harness = await makeRuntimeHarness()
      try {
        const piston = blockPosition(8, 64, 8)
        const source = blockPosition(8, 64, 7)
        const destination = blockPosition(8, 64, 6)
        const kind = containerKindForStorageBlock(type)
        if (kind === undefined) throw new Error(`${type} has no container kind`)
        const id = containerIdAt(harness.dimension, source)
        const slots = Array.from({ length: containerCapacity(kind) }, (_, slot) =>
          slot === 0 ? { ...itemStack('dirt', 1), durability: null } : null)
        await Effect.runPromise(harness.world.chunkStore.setBlock(piston, blockIdOf('piston')))
        await Effect.runPromise(harness.world.chunkStore.setBlock(source, blockIdOf(type)))
        await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
          version: CONTAINER_STORAGE_SNAPSHOT_VERSION, containers: [{ id, kind, slots }],
        }))
        const storage = await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)

        harness.runtime.applyPoweredPistonTransition({
          dimension: harness.dimension, piston, facing: 'north', kind: 'normal', state: 'retracted', powered: true,
        })

        expect(await readWorldBlock(harness.world, source)).toEqual({ _tag: 'Block', block: blockIdOf(type) })
        expect(await readWorldBlock(harness.world, destination)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
        expect(await Effect.runPromise(harness.world.inventory.containerStorageSnapshot)).toEqual(storage)
        expect(harness.batches).toHaveLength(0)
        expect(harness.redstoneDirty).toEqual([])
        expect(harness.sessionDirtyCalls()).toBe(0)
      } finally {
        await harness.close()
      }
    },
  )

  it('leaves a brewing stand in place when a piston would move it', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = blockPosition(8, 64, 7)
      const destination = blockPosition(8, 64, 6)
      const bottle = Result.getOrThrow(makeItemStack('water_bottle', 1))
      const state = Result.getOrThrow(setBrewingBottle(Result.getOrThrow(emptyBrewingState()), 0, bottle))
      const stands = makeBrewingStands({ stands: [{ dimension: 'overworld', position: source, state }] })
      const brewingService = Effect.runSync(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
      await Effect.runPromise(harness.world.chunkStore.setBlock(piston, blockIdOf('piston')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(source, blockIdOf('brewing_stand')))
      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension, piston, facing: 'north', kind: 'normal', state: 'retracted', powered: true,
      })
      expect(await readWorldBlock(harness.world, source)).toEqual({ _tag: 'Block', block: blockIdOf('brewing_stand') })
      expect(await readWorldBlock(harness.world, destination)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
      expect(harness.batches).toHaveLength(0)
      expect(Effect.runSync(stands.snapshot(brewingService, harness.coordinator)).stands).toEqual([{ dimension: 'overworld', position: source, state }])
    } finally {
      await harness.close()
    }
  })

  it.each(['furnace', 'smoker', 'blast_furnace'] as const)('does not push %s with a normal piston', async (type) => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = blockPosition(8, 64, 7)
      const destination = blockPosition(8, 64, 6)
      await Effect.runPromise(harness.world.chunkStore.setBlock(piston, blockIdOf('piston')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(source, blockIdOf(type)))
      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension, piston, facing: 'north', kind: 'normal', state: 'retracted', powered: true,
      })
      expect(await readWorldBlock(harness.world, source)).toEqual({ _tag: 'Block', block: blockIdOf(type) })
      expect(await readWorldBlock(harness.world, destination)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
      expect(harness.batches).toHaveLength(0)
    } finally {
      await harness.close()
    }
  })

  it.each(['obsidian', 'nether_portal', 'furnace', 'smoker', 'blast_furnace', 'brewing_stand', 'lever', 'powered_rail'] as const)('does not push or pull %s through the host', async (type) => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const head = blockPosition(8, 64, 7)
      const target = blockPosition(8, 64, 6)
      await Effect.runPromise(harness.world.chunkStore.setBlock(piston, blockIdOf('sticky_piston')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(head, blockIdOf(type)))

      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension, piston, facing: 'north', kind: 'sticky', state: 'retracted', powered: true,
      })
      expect(await readWorldBlock(harness.world, head)).toEqual({ _tag: 'Block', block: blockIdOf(type) })
      expect(await readWorldBlock(harness.world, target)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
      expect(harness.batches).toHaveLength(0)

      await Effect.runPromise(harness.world.chunkStore.setBlock(head, blockIdOf('piston_head')))
      await Effect.runPromise(harness.world.chunkStore.setBlock(target, blockIdOf(type)))
      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension, piston, facing: 'north', kind: 'sticky', state: 'extended', powered: false,
      })
      expect(await readWorldBlock(harness.world, head)).toEqual({ _tag: 'Block', block: blockIdOf('air') })
      expect(await readWorldBlock(harness.world, target)).toEqual({ _tag: 'Block', block: blockIdOf(type) })
    } finally {
      await harness.close()
    }
  })

  it('leaves an immovable block and retracted piston unchanged when extension is blocked', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = { x: 8, y: 64, z: 7 }
      const head = { x: 8, y: 64, z: 7 }
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(piston.x, piston.y, piston.z),
        blockIdOf('piston'),
      ))
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(source.x, source.y, source.z),
        blockIdOf('bedrock'),
      ))

      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension,
        piston,
        facing: 'north',
        kind: 'normal',
        state: 'retracted',
        powered: true,
      })

      expect(await readWorldBlock(harness.world, piston)).toEqual({
        _tag: 'Block',
        block: blockIdOf('piston'),
      })
      expect(await readWorldBlock(harness.world, source)).toEqual({
        _tag: 'Block',
        block: blockIdOf('bedrock'),
      })
      expect(await readWorldBlock(harness.world, head)).toEqual({
        _tag: 'Block',
        block: blockIdOf('bedrock'),
      })
      expect(harness.redstoneDirty).toEqual([])
      expect(harness.sessionDirtyCalls()).toBe(0)
    } finally {
      await harness.close()
    }
  })

  it('does not commit a piston plan when its source changes before commit', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const source = { x: 8, y: 64, z: 7 }
      const destination = { x: 8, y: 64, z: 6 }
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(piston.x, piston.y, piston.z),
        blockIdOf('piston'),
      ))
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(source.x, source.y, source.z),
        blockIdOf('stone'),
      ))

      let sourceReadCount = 0
      const originalChunkStore = harness.dimensionContext.chunkStore
      const sourceChangingChunkStore = new Proxy(originalChunkStore, {
        get: (target, property, receiver) => {
          if (property !== 'getBlock') return Reflect.get(target, property, receiver)
          return (position: Parameters<typeof originalChunkStore.getBlock>[0]) => {
            if (position.x === source.x && position.y === source.y && position.z === source.z) {
              sourceReadCount += 1
              if (sourceReadCount === 2) {
                return Effect.succeed({ _tag: 'Block' as const, block: blockIdOf('air') })
              }
            }
            return originalChunkStore.getBlock(position)
          }
        },
      })
      const dimensionContext: RedstoneDimensionChunkContext = {
        ...harness.dimensionContext,
        chunkStore: sourceChangingChunkStore,
      }
      const runtime = makeRedstoneContainerRuntime({
        ...harness.runtimeContext,
        dimensionContexts: new Map([[harness.dimension, dimensionContext]]),
      })

      expect(() => runtime.applyPoweredPistonTransition({
        dimension: harness.dimension,
        piston,
        facing: 'north',
        kind: 'normal',
        state: 'retracted',
        powered: true,
      })).toThrow('piston source changed before commit')

      expect(sourceReadCount).toBe(2)
      expect(harness.batches).toEqual([])
      expect(await readWorldBlock(harness.world, piston)).toEqual({
        _tag: 'Block',
        block: blockIdOf('piston'),
      })
      expect(await readWorldBlock(harness.world, source)).toEqual({
        _tag: 'Block',
        block: blockIdOf('stone'),
      })
      expect(await readWorldBlock(harness.world, destination)).toEqual({
        _tag: 'Block',
        block: blockIdOf('air'),
      })
      expect(harness.redstoneDirty).toEqual([])
      expect(harness.sessionDirtyCalls()).toBe(0)
    } finally {
      await harness.close()
    }
  })

  it('pulls the sticky piston block back when the piston retracts', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const piston = blockPosition(8, 64, 8)
      const head = { x: 8, y: 64, z: 7 }
      const pulledBlock = { x: 8, y: 64, z: 6 }
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(piston.x, piston.y, piston.z),
        blockIdOf('piston'),
      ))
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(head.x, head.y, head.z),
        blockIdOf('piston_head'),
      ))
      await Effect.runPromise(harness.world.chunkStore.setBlock(
        blockPosition(pulledBlock.x, pulledBlock.y, pulledBlock.z),
        blockIdOf('stone'),
      ))

      harness.runtime.applyPoweredPistonTransition({
        dimension: harness.dimension,
        piston,
        facing: 'north',
        kind: 'sticky',
        state: 'extended',
        powered: false,
      })

      expect(await readWorldBlock(harness.world, piston)).toEqual({
        _tag: 'Block',
        block: blockIdOf('piston'),
      })
      expect(await readWorldBlock(harness.world, head)).toEqual({
        _tag: 'Block',
        block: blockIdOf('stone'),
      })
      expect(await readWorldBlock(harness.world, pulledBlock)).toEqual({
        _tag: 'Block',
        block: blockIdOf('air'),
      })
      expect(harness.redstoneDirty).toEqual([true])
      expect(harness.sessionDirtyCalls()).toBe(1)
    } finally {
      await harness.close()
    }
  })

  // A floor torch is attached to the block below it, which is the one face it does not power.
  it.each([
    { side: 'east', offset: [1, 0, 0], driven: true },
    { side: 'west', offset: [-1, 0, 0], driven: true },
    { side: 'south', offset: [0, 0, 1], driven: true },
    { side: 'north', offset: [0, 0, -1], driven: true },
    { side: 'below (the consumer is on the torch)', offset: [0, -1, 0], driven: true },
    { side: 'above (the torch stands on the consumer)', offset: [0, 1, 0], driven: false },
  ] as const)('a floor torch on the $side side of a lamp or door drives it: $driven', async ({ offset: [dx, dy, dz], driven }) => {
    for (const consumer of ['redstone_lamp', 'door'] as const) {
      const harness = await makeRuntimeHarness()
      try {
        await placeBlocks(harness, [
          [{ x: 8, y: 64, z: 8 }, consumer],
          [{ x: 8 + dx, y: 64 + dy, z: 8 + dz }, 'redstone_torch'],
        ])

        const settled = await settleRedstone(harness)

        expect(consumer === 'door' ? settled.opened : settled.lit).toEqual(driven ? ['8,64,8'] : [])
      } finally {
        await harness.close()
      }
    }
  })

  it.each([
    { support: 'powered', leverActive: true, lit: ['8,64,8'] },
    { support: 'unpowered', leverActive: false, lit: ['9,65,8'] },
  ])('a floor torch is inverted by its support lamp: $support', async ({ leverActive, lit }) => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = { x: 7, y: 64, z: 8 }
      await placeBlocks(harness, [
        [lever, 'lever'],
        [{ x: 8, y: 64, z: 8 }, 'redstone_lamp'],
        [{ x: 8, y: 65, z: 8 }, 'redstone_torch'],
        [{ x: 9, y: 65, z: 8 }, 'redstone_lamp'],
      ])
      const { leverKeyOf, leverStates } = harness.runtimeContext
      leverStates.set(leverKeyOf({ dimension: harness.dimension, position: lever }), { dimension: 'overworld', position: lever, active: leverActive })

      expect((await settleRedstone(harness)).lit).toEqual(lit)
    } finally {
      await harness.close()
    }
  })

  it('accepts a torch in the bottom layer, whose support is outside the world', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeBlocks(harness, [
        [{ x: 8, y: 0, z: 8 }, 'redstone_torch'],
        [{ x: 9, y: 0, z: 8 }, 'redstone_lamp'],
      ])

      expect((await settleRedstone(harness)).lit).toEqual(['9,0,8'])
    } finally {
      await harness.close()
    }
  })

  // A lever and wire on the far side of a plain block, a torch on it, and a lamp the block does not touch.
  const floorTorchCircuit = async (harness: Harness, support: BlockType) => {
    const lever = { x: 6, y: 64, z: 8 }
    await placeBlocks(harness, [
      [lever, 'lever'],
      [{ x: 7, y: 64, z: 8 }, 'redstone_wire'],
      [{ x: 8, y: 64, z: 8 }, support],
      [{ x: 8, y: 65, z: 8 }, 'redstone_torch'],
      [{ x: 9, y: 65, z: 8 }, 'redstone_lamp'],
    ])
    return lever
  }

  it('turns a floor torch off while the plain block under it is powered and on again after', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = await floorTorchCircuit(harness, 'stone')

      expect((await settleRedstone(harness)).lit).toEqual(['9,65,8'])
      setLever(harness, lever, true)
      expect((await settleRedstone(harness)).darkened).toEqual(['9,65,8'])
      setLever(harness, lever, false)
      expect((await settleRedstone(harness)).lit).toEqual(['9,65,8'])
    } finally {
      await harness.close()
    }
  })

  it('leaves a torch on glass alight while the wire beside the glass is powered', async () => {
    const harness = await makeRuntimeHarness()
    try {
      setLever(harness, await floorTorchCircuit(harness, 'glass'), true)

      expect((await settleRedstone(harness)).lit).toEqual(['9,65,8'])
    } finally {
      await harness.close()
    }
  })

  it('follows a support block that is broken or placed without a resync', async () => {
    const harness = await makeRuntimeHarness()
    try {
      setLever(harness, await floorTorchCircuit(harness, 'stone'), true)
      expect((await settleRedstone(harness)).lit).toEqual([])

      await placeBlocks(harness, [[{ x: 8, y: 64, z: 8 }, 'air']])
      expect((await tickRedstone(harness)).lit).toEqual(['9,65,8'])

      await placeBlocks(harness, [[{ x: 8, y: 64, z: 8 }, 'stone']])
      expect((await tickRedstone(harness)).darkened).toEqual(['9,65,8'])
    } finally {
      await harness.close()
    }
  })

  // `facing` points away from the block a wall torch hangs on.
  it.each([
    { facing: 'north', dx: 0, dz: -1 },
    { facing: 'south', dx: 0, dz: 1 },
    { facing: 'west', dx: -1, dz: 0 },
    { facing: 'east', dx: 1, dz: 0 },
  ] as const)('a wall torch facing $facing goes out while its plain block is powered and relights after', async ({ facing, dx, dz }) => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = { x: 8 - 2 * dx, y: 64, z: 8 - 2 * dz }
      const consumer = `${8 + 2 * dx},64,${8 + 2 * dz}`
      await placeBlocks(harness, [
        [lever, 'lever'],
        [{ x: 8 - dx, y: 64, z: 8 - dz }, 'redstone_wire'],
        [{ x: 8, y: 64, z: 8 }, 'stone'],
        [{ x: 8 + 2 * dx, y: 64, z: 8 + 2 * dz }, 'redstone_lamp'],
      ])
      await placeWallTorch(harness, { x: 8 + dx, y: 64, z: 8 + dz }, facing)

      expect((await settleRedstone(harness)).lit).toEqual([consumer])
      setLever(harness, lever, true)
      expect((await settleRedstone(harness)).darkened).toEqual([consumer])
      setLever(harness, lever, false)
      expect((await settleRedstone(harness)).lit).toEqual([consumer])
    } finally {
      await harness.close()
    }
  })

  it('a wall torch lights every neighbour except the lamp it hangs on', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const neighbours = [[10, 64, 8], [9, 65, 8], [9, 63, 8], [9, 64, 7], [9, 64, 9]] as const
      await placeBlocks(harness, [
        [{ x: 8, y: 64, z: 8 }, 'redstone_lamp'],
        ...neighbours.map(([x, y, z]) => [{ x, y, z }, 'redstone_lamp'] as const),
      ])
      await placeWallTorch(harness, { x: 9, y: 64, z: 8 }, 'east')

      expect((await settleRedstone(harness)).lit.toSorted()).toEqual(neighbours.map((cell) => cell.join(',')).toSorted())
    } finally {
      await harness.close()
    }
  })

  it('lights a wall torch saved as unlit when nothing powers its block', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeBlocks(harness, [
        [{ x: 8, y: 64, z: 8 }, 'stone'],
        [{ x: 10, y: 64, z: 8 }, 'redstone_lamp'],
      ])
      await placeWallTorch(harness, { x: 9, y: 64, z: 8 }, 'east', false)

      expect((await settleRedstone(harness)).lit).toEqual(['10,64,8'])
    } finally {
      await harness.close()
    }
  })

  it('a powered plain block drives the lamp and door beside it but not the wire', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = { x: 6, y: 64, z: 8 }
      await placeBlocks(harness, [
        [lever, 'lever'],
        [{ x: 7, y: 64, z: 8 }, 'redstone_wire'],
        [{ x: 8, y: 64, z: 8 }, 'stone'],
        [{ x: 9, y: 64, z: 8 }, 'redstone_lamp'],
        [{ x: 8, y: 65, z: 8 }, 'door'],
        [{ x: 8, y: 64, z: 9 }, 'redstone_wire'],
        [{ x: 8, y: 64, z: 10 }, 'redstone_lamp'],
      ])
      setLever(harness, lever, true)

      const settled = await settleRedstone(harness)

      expect(settled.lit).toEqual(['9,64,8'])
      expect(settled.opened).toEqual(['8,65,8'])
    } finally {
      await harness.close()
    }
  })

  it('keeps a wall torch facing and lit state across a saved session', async () => {
    const lever = { x: 8, y: 63, z: 8 }
    const torch = blockPosition(9, 64, 8)
    const before = await makeRuntimeHarness()
    const saved = await (async () => {
      try {
        await placeBlocks(before, [
          [lever, 'lever'],
          [{ x: 8, y: 64, z: 8 }, 'redstone_lamp'],
          [{ x: 10, y: 64, z: 8 }, 'redstone_lamp'],
        ])
        await placeWallTorch(before, torch, 'east')
        return await Effect.runPromise(Effect.gen(function* () {
          const chunks = yield* snapshotResidentChunks(before.world.worldgenChunkStore)
          yield* saveSession({
            sessionId: 'wall-torch',
            revision: 'r1',
            metadata: { name: 'wall torch', mode: 'survival', difficulty: 'normal' },
            state: sessionState(1),
            chunks: chunks.map((chunk) => ({ dimension: 'overworld', chunk })),
          })
          return yield* loadSessionChunks(Option.getOrThrow(yield* loadSession('wall-torch')))
        }).pipe(Effect.provide(InMemoryStorageLayer)))
      } finally {
        await before.close()
      }
    })()

    const after = await makeRuntimeHarness(() => Effect.succeed(Option.getOrThrow(Option.fromUndefinedOr(saved[0])).chunk))
    try {
      expect(await Effect.runPromise(after.world.chunkStore.getBlockWithState(torch))).toMatchObject({
        block: blockIdOf('redstone_wall_torch'),
        state: { facing: 'east', lit: true },
      })
      setLever(after, lever, true)
      expect((await settleRedstone(after)).lit).toEqual(['8,64,8'])
      setLever(after, lever, false)
      expect((await settleRedstone(after)).lit).toEqual(['10,64,8'])
    } finally {
      await after.close()
    }
  })
})

describe('redstone parts read their block state', () => {
  const OFFSET = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] } as const
  const FACINGS = ['north', 'south', 'west', 'east'] as const
  const centre = { x: 8, y: 64, z: 8 }
  const towards = (facing: keyof typeof OFFSET, distance = 1) => ({
    x: centre.x + OFFSET[facing][0] * distance, y: centre.y, z: centre.z + OFFSET[facing][2] * distance,
  })
  const behind = { north: 'south', south: 'north', west: 'east', east: 'west' } as const

  const placeStated = async (
    harness: Harness, { x, y, z }: RedstoneBlockPosition, type: BlockType,
    state?: Parameters<Harness['world']['chunkStore']['setBlock']>[2],
  ) => {
    for (const store of [harness.world.worldgenChunkStore, harness.world.chunkStore]) {
      await Effect.runPromise(store.setBlock(blockPosition(x, y, z), blockIdOf(type), state))
    }
  }

  const componentsOf = (harness: Harness) => {
    const snapshots: Array<RedstoneWorldSnapshot> = []
    const real = harness.runtimeContext.redstoneRuntime
    const runtime = makeRedstoneContainerRuntime({
      ...harness.runtimeContext,
      redstoneRuntime: { ...real, syncSnapshot: (snapshot) => { snapshots.push(snapshot); return real.syncSnapshot(snapshot) } },
    })
    Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
    return { runtime, snapshots, components: snapshots[0]?.components ?? [] }
  }

  const circuitStates = [
    [{ x: 2, y: 64, z: 2 }, 'repeater', { facing: 'east', powered: false, delay: 3, locked: false }],
    [{ x: 2, y: 64, z: 6 }, 'comparator', { facing: 'west', powered: false, mode: 'subtract' }],
    [{ x: 6, y: 64, z: 2 }, 'observer', { facing: 'east', powered: false }],
  ] as const
  const circuitWiring = [
    { kind: 'repeater', inputFrom: { x: 1, y: 64, z: 2 }, outputTo: { x: 3, y: 64, z: 2 }, delayTicks: 3 },
    {
      kind: 'comparator', inputFrom: { x: 3, y: 64, z: 6 }, outputTo: { x: 1, y: 64, z: 6 }, mode: 'subtract',
      sideInputs: [{ x: 2, y: 64, z: 5 }, { x: 2, y: 64, z: 7 }],
    },
    { kind: 'observer', outputTo: { x: 5, y: 64, z: 2 } },
  ]

  it.each(FACINGS.flatMap((facing) => (['repeater', 'comparator'] as const).map((type) => ({ facing, type }))))(
    'a $type facing $facing carries a signal from behind to its front',
    async ({ facing, type }) => {
      const harness = await makeRuntimeHarness()
      try {
        await placeStated(harness, towards(behind[facing]), 'redstone_torch')
        await placeStated(harness, centre, type, type === 'repeater'
          ? { facing, powered: false, delay: 1, locked: false }
          : { facing, powered: false, mode: 'compare' })
        await placeStated(harness, towards(facing), 'redstone_lamp')
        expect((await settleRedstone(harness)).lit).toEqual([`${towards(facing).x},64,${towards(facing).z}`])
      } finally {
        await harness.close()
      }
    },
  )

  it('wires facing, delay and mode as the states say, before and after a saved session', async () => {
    const before = await makeRuntimeHarness()
    const saved = await (async () => {
      try {
        for (const [position, type, state] of circuitStates) await placeStated(before, position, type, state)
        expect(componentsOf(before).components).toMatchObject(circuitWiring)
        return await Effect.runPromise(Effect.gen(function* () {
          const chunks = yield* snapshotResidentChunks(before.world.worldgenChunkStore)
          yield* saveSession({
            sessionId: 'oriented',
            revision: 'r1',
            metadata: { name: 'oriented', mode: 'survival', difficulty: 'normal' },
            state: sessionState(1),
            chunks: chunks.map((chunk) => ({ dimension: 'overworld', chunk })),
          })
          return yield* loadSessionChunks(Option.getOrThrow(yield* loadSession('oriented')))
        }).pipe(Effect.provide(InMemoryStorageLayer)))
      } finally {
        await before.close()
      }
    })()

    const after = await makeRuntimeHarness(() => Effect.succeed(Option.getOrThrow(Option.fromUndefinedOr(saved[0])).chunk))
    try {
      expect(componentsOf(after).components).toMatchObject(circuitWiring)
    } finally {
      await after.close()
    }
  })

  const REPEATER = { powered: false, delay: 1, locked: false } as const

  // One redstone tick each for the lock lever, the locker and the freed repeater, then the two mx-redstone waits before a lamp goes dark.
  const LOCK_RELEASE_GAME_TICKS = (1 + 1 + 1 + 2) * GAME_TICKS_PER_REDSTONE_TICK

  // The locked repeater faces north with its lever at z + 1. The locker sits at x - 1 with its own lever at x - 2.
  const lockCircuit = async (harness: Harness, locker: BlockType, lockerState: Parameters<Harness['world']['chunkStore']['setBlock']>[2]) => {
    const [input, lock] = [towards('south'), towards('west', 2)]
    await placeStated(harness, input, 'lever')
    await placeStated(harness, centre, 'repeater', { ...REPEATER, facing: 'north' })
    await placeStated(harness, towards('north'), 'redstone_lamp')
    await placeStated(harness, towards('west'), locker, lockerState)
    await placeStated(harness, lock, 'lever')
    return { input, lock }
  }

  it.each([
    ['repeater', { ...REPEATER, facing: 'east' }],
    ['comparator', { facing: 'east', powered: false, mode: 'compare' }],
  ] as const)('a powered %s pointing at its side holds a repeater in either state until it lets go', async (locker, state) => {
    const harness = await makeRuntimeHarness()
    try {
      const { input, lock } = await lockCircuit(harness, locker, state)
      setLever(harness, lock, true)
      await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)
      setLever(harness, input, true)
      expect((await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)).lit).toEqual([])

      setLever(harness, lock, false)
      expect((await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)).lit).toEqual(['8,64,7'])

      setLever(harness, lock, true)
      await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)
      setLever(harness, input, false)
      expect((await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)).darkened).toEqual([])

      setLever(harness, lock, false)
      expect((await settleRedstone(harness, LOCK_RELEASE_GAME_TICKS)).darkened).toEqual(['8,64,7'])
    } finally {
      await harness.close()
    }
  })

  it.each([
    ['repeater', { ...REPEATER, facing: 'north' }],
    ['redstone_wire', undefined],
  ] as const)('a powered %s beside a repeater that does not point at it leaves the repeater unlocked', async (locker, state) => {
    const harness = await makeRuntimeHarness()
    try {
      const { input, lock } = await lockCircuit(harness, locker, state)
      await placeStated(harness, { ...towards('west'), z: centre.z + 1 }, 'redstone_torch')
      setLever(harness, lock, true)
      await settleRedstone(harness)
      setLever(harness, input, true)
      expect((await settleRedstone(harness)).lit).toEqual(['8,64,7'])
    } finally {
      await harness.close()
    }
  })

  /** Saves the harness's world and opens it in a new one, through the stored session. */
  const reopen = async (before: Harness) => {
    const { head, chunks } = await Effect.runPromise(Effect.gen(function* () {
      const resident = yield* snapshotResidentChunks(before.world.worldgenChunkStore)
      yield* saveSession({
        sessionId: 'circuit',
        revision: 'r1',
        metadata: { name: 'circuit', mode: 'survival', difficulty: 'normal' },
        state: {
          ...sessionState(1),
          redstone: {
            levers: [...before.runtimeContext.leverStates.values()],
            outputs: yield* before.runtime.savedRedstoneOutputs,
          },
        },
        chunks: resident.map((chunk) => ({ dimension: 'overworld', chunk })),
      })
      const opened = Option.getOrThrow(yield* loadSession('circuit'))
      return { head: opened, chunks: yield* loadSessionChunks(opened) }
    }).pipe(Effect.provide(InMemoryStorageLayer)))
    const [saved] = chunks
    if (saved === undefined) throw new Error('the saved world has no chunk')
    return makeRuntimeHarness(() => Effect.succeed(saved.chunk), createHostRedstoneState(Option.some(head)))
  }

  const DOOR = towards('north')
  const DOOR_CELL = `${DOOR.x},${DOOR.y},${DOOR.z}`
  const openCircuits: ReadonlyArray<readonly [string, (harness: Harness) => Promise<string>]> = [
    ...([
      ['repeater', { ...REPEATER, facing: 'east' }],
      ['comparator', { facing: 'east', powered: false, mode: 'compare' }],
    ] as const).map(([locker, state]) => [`a repeater a ${locker} locked on`, async (harness: Harness) => {
      const { input, lock } = await lockCircuit(harness, locker, state)
      await placeStated(harness, DOOR, 'door')
      setLever(harness, input, true)
      const { opened } = await settleRedstone(harness)
      setLever(harness, lock, true)
      await settleRedstone(harness)
      setLever(harness, input, false)
      expect((await settleRedstone(harness)).powered).toEqual([])
      return opened.join()
    }] as const),
    ['a comparator', async (harness) => {
      await placeStated(harness, towards('south'), 'lever')
      await placeStated(harness, centre, 'comparator', { facing: 'north', powered: false, mode: 'compare' })
      await placeStated(harness, DOOR, 'door')
      setLever(harness, towards('south'), true)
      return (await settleRedstone(harness)).opened.join()
    }],
    ['a repeater with the longest delay', async (harness) => {
      await placeStated(harness, towards('south'), 'lever')
      await placeStated(harness, centre, 'repeater', { ...REPEATER, delay: 4, facing: 'north' })
      await placeStated(harness, DOOR, 'door')
      setLever(harness, towards('south'), true)
      return (await settleRedstone(harness, 20)).opened.join()
    }],
    // Each torch hangs on a block the other one's wire powers; the lever only chose which one is lit.
    ['a latch of two torches', async (harness) => {
      const setter = { x: 12, y: 64, z: 11 }
      const wires = [[10, 9], [11, 11], [10, 11], [9, 11], [8, 11], [7, 11], [7, 10]] as const
      for (const [x, z] of wires) await placeStated(harness, { x, y: 64, z }, 'redstone_wire')
      await placeStated(harness, { x: 8, y: 64, z: 9 }, 'stone')
      await placeStated(harness, { x: 7, y: 64, z: 9 }, 'redstone_wire')
      await placeWallTorch(harness, { x: 9, y: 64, z: 9 }, 'east')
      await placeStated(harness, { x: 11, y: 64, z: 9 }, 'stone')
      await placeWallTorch(harness, { x: 11, y: 64, z: 10 }, 'south')
      await placeStated(harness, { x: 7, y: 64, z: 8 }, 'redstone_wire')
      await placeStated(harness, { x: 7, y: 64, z: 7 }, 'redstone_wire')
      await placeStated(harness, DOOR, 'door')
      await placeStated(harness, setter, 'lever')
      setLever(harness, setter, true)
      const { opened } = await settleRedstone(harness)
      setLever(harness, setter, false)
      expect((await settleRedstone(harness, 40)).powered).toEqual([])
      return opened.join()
    }],
  ]

  it.each(openCircuits)('a door that %s holds open stays open when the world is reopened', async (_, openDoor) => {
    const before = await makeRuntimeHarness()
    let after: Harness | undefined
    try {
      expect(await openDoor(before)).toBe(DOOR_CELL)
      await placeStated(before, DOOR, 'door_open')
      after = await reopen(before)
      expect((await settleRedstone(after, 40)).powered).toEqual([true])
      expect((await Effect.runPromise(after.runtime.savedRedstoneOutputs))).toEqual(await Effect.runPromise(before.runtime.savedRedstoneOutputs))
    } finally {
      await before.close()
      await after?.close()
    }
  })

  it('keeps the outputs of a chunk that left and drops those of a part that was broken', async () => {
    const harness = await makeRuntimeHarness()
    const elsewhere = await makeRuntimeHarness()
    const outputs = () => Effect.runPromise(harness.runtime.savedRedstoneOutputs)
    try {
      await placeStated(harness, towards('south'), 'lever')
      await placeStated(harness, centre, 'repeater', { ...REPEATER, facing: 'north' })
      await placeStated(harness, DOOR, 'door_open')
      setLever(harness, towards('south'), true)
      await settleRedstone(harness)
      const saved = [{ dimension: 'overworld', position: centre, level: 15 }]
      expect(await outputs()).toEqual(saved)

      const withoutChunk = { ...harness.dimensionContext, worldgenChunkStore: elsewhere.world.worldgenChunkStore }
      Effect.runSync(harness.runtime.syncRedstoneSnapshot(withoutChunk))
      await tickRedstone(harness)
      expect(await outputs()).toEqual(saved)
      expect((await settleRedstone(harness)).powered).toEqual([true])

      harness.dimensionContext.streamLoaded.add('0,0')
      await placeStated(harness, centre, 'air')
      await settleRedstone(harness)
      expect(await outputs()).toEqual([])
    } finally {
      await harness.close()
      await elsewhere.close()
    }
  })

  describe('an open door', () => {
    const LEVER = towards('south')
    const openedByHand = { facing: 'east', half: 'lower', hinge: 'left', open: true, powered: false } as const
    const withHarness = async (run: (harness: Harness) => Promise<void>) => {
      const harness = await makeRuntimeHarness()
      try {
        await run(harness)
      } finally {
        await harness.close()
      }
    }

    it.each([['door_open', undefined], ['door', openedByHand]] as const)('stays open with no circuit: %s', (type, state) =>
      withHarness(async (harness) => {
        await placeStated(harness, centre, type, state)
        expect((await settleRedstone(harness, 40)).powered).toEqual([])
      }))

    it('stays open when a player opens it after the circuit has seen it closed', () => withHarness(async (harness) => {
      await placeStated(harness, centre, 'door', { ...openedByHand, open: false })
      expect((await settleRedstone(harness)).powered).toEqual([])
      await placeStated(harness, centre, 'door', openedByHand)
      expect((await settleRedstone(harness, 40)).powered).toEqual([])
    }))

    it('stays open beside a lever that is on, and closes once when the lever goes off', () => withHarness(async (harness) => {
      await placeStated(harness, centre, 'door_open')
      await placeStated(harness, LEVER, 'lever')
      setLever(harness, LEVER, true)
      expect((await settleRedstone(harness, 40)).powered).toEqual([true])
      setLever(harness, LEVER, false)
      expect((await settleRedstone(harness, 40)).powered).toEqual([false])
    }))

    it('stays open until its lever loads, and closes when that lever goes off', () => withHarness(async (harness) => {
      await placeStated(harness, centre, 'door_open')
      expect((await settleRedstone(harness)).powered).toEqual([])
      await placeStated(harness, LEVER, 'lever')
      setLever(harness, LEVER, true)
      expect((await settleRedstone(harness)).powered).toEqual([true])
      setLever(harness, LEVER, false)
      expect((await settleRedstone(harness)).powered).toEqual([false])
    }))

    it('closes when the lever that holds it open is gone', () => withHarness(async (harness) => {
      await placeStated(harness, centre, 'door_open')
      await placeStated(harness, LEVER, 'lever')
      setLever(harness, LEVER, true)
      expect((await settleRedstone(harness)).powered).toEqual([true])
      await placeStated(harness, LEVER, 'air')
      expect((await settleRedstone(harness)).powered).toEqual([false])
    }))
  })

  it.each([['piston', 'normal'], ['sticky_piston', 'sticky']] as const)('installs a %s as a %s piston', async (type, kind) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, type, { facing: 'north', extended: false })
      expect(componentsOf(harness).components).toMatchObject([{ kind: 'piston', pistonKind: kind }])
    } finally {
      await harness.close()
    }
  })

  it('keeps the previous wiring for parts saved without a state', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, { x: 2, y: 64, z: 2 }, 'repeater')
      await placeStated(harness, { x: 2, y: 64, z: 6 }, 'comparator')
      await placeStated(harness, { x: 6, y: 64, z: 2 }, 'observer')
      expect(componentsOf(harness).components).toMatchObject([
        { kind: 'repeater', inputFrom: { x: 2, y: 64, z: 3 }, outputTo: { x: 2, y: 64, z: 1 }, delayTicks: 1 },
        {
          kind: 'comparator', inputFrom: { x: 2, y: 64, z: 7 }, outputTo: { x: 2, y: 64, z: 5 }, mode: 'compare',
          sideInputs: [{ x: 1, y: 64, z: 6 }, { x: 3, y: 64, z: 6 }],
        },
        // The observer watches the cell at z + 1 and emits at z - 1.
        { kind: 'observer', outputTo: { x: 6, y: 64, z: 1 } },
      ])
    } finally {
      await harness.close()
    }
  })

  it.each(['east', 'west'] as const)('an observer facing %s watches the cell in front of it', async (facing) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'observer', { facing, powered: false })
      await placeStated(harness, towards(facing), 'dirt')
      expect(componentsOf(harness).components).toMatchObject([
        { kind: 'observer', observedBlock: String(blockIdOf('dirt')) },
      ])
    } finally {
      await harness.close()
    }
  })

  it.each(['east', 'west', 'south'] as const)('a comparator facing %s reads the container behind it', async (facing) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'comparator', { facing, powered: false, mode: 'compare' })
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{
          id: containerIdAt(harness.dimension, towards(behind[facing])), kind: 'hopper',
          slots: [{ ...itemStack('dirt', 32), durability: null }, null, null, null, null],
        }],
      }))
      expect(componentsOf(harness).components.find((component) => component.kind === 'comparator')?.containerSlots?.[0])
        .toEqual({ count: 32, maxStack: 64 })
    } finally {
      await harness.close()
    }
  })

  it.each([
    { facing: undefined, at: [8.5, 64.5, 7.75] },
    { facing: 'south', at: [8.5, 64.5, 9.25] },
    { facing: 'east', at: [9.25, 64.5, 8.5] },
    { facing: 'up', at: [8.5, 65.25, 8.5] },
  ] as const)('drops from a dropper facing $facing on that side', async ({ facing, at }) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'dropper', facing === undefined ? undefined : { facing, triggered: false })
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{
          id: containerIdAt(harness.dimension, centre), kind: 'dropper',
          slots: [{ ...itemStack('dirt', 1), durability: null }, ...Array.from({ length: 8 }, () => null)],
        }],
      }))
      const { runtime } = componentsOf(harness)
      Effect.runSync(runtime.applyDropperTrigger(harness.dimension, centre))
      const drops = await Effect.runPromise(harness.world.entities.snapshot)
      expect(JSON.stringify(drops)).toContain(`"x":${at[0]},"y":${at[1]},"z":${at[2]}`)
    } finally {
      await harness.close()
    }
  })

  it('fires an observer when the watched cell changes without a full sync', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const watched = towards('north')
      await placeStated(harness, centre, 'observer', { facing: 'north', powered: false })
      await placeStated(harness, watched, 'repeater', { ...REPEATER, facing: 'north' })
      await placeStated(harness, towards('south'), 'powered_rail')
      expect((await settleRedstone(harness)).opened).toEqual([])

      Effect.runSync(harness.runtime.refreshWatchedParts(harness.dimensionContext))
      expect((await tickRedstone(harness)).powered).toEqual([])

      await placeStated(harness, watched, 'repeater', { ...REPEATER, facing: 'north', delay: 2 })
      Effect.runSync(harness.runtime.refreshWatchedParts(harness.dimensionContext))
      const { powered } = await tickRedstone(harness)
      expect(powered).toEqual([true, false])
    } finally {
      await harness.close()
    }
  })

  it('re-reads a container behind a comparator, and only installs a circuit that changed', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'comparator', { facing: 'north', powered: false, mode: 'compare' })
      const id = containerIdAt(harness.dimension, towards('south'))
      const store = (count: number) => Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id, kind: 'hopper', slots: [{ ...itemStack('dirt', count), durability: null }, null, null, null, null] }],
      }))
      await store(1)
      const { runtime, snapshots } = componentsOf(harness)
      Effect.runSync(runtime.refreshWatchedParts(harness.dimensionContext))
      expect(snapshots).toHaveLength(1)

      await store(2)
      Effect.runSync(runtime.refreshWatchedParts(harness.dimensionContext))
      expect(snapshots).toHaveLength(2)
      expect(snapshots[1]?.components[0]?.containerSlots?.[0]).toEqual({ count: 2, maxStack: 64 })
    } finally {
      await harness.close()
    }
  })

  it('leaves an observer silent about a cell outside the world', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, { x: 8, y: 255, z: 8 }, 'observer', { facing: 'up', powered: false })
      expect(componentsOf(harness).components[0]).not.toHaveProperty('observedBlock')
    } finally {
      await harness.close()
    }
  })

  it('does nothing when no circuit was synced', async () => {
    const harness = await makeRuntimeHarness()
    try {
      expect(() => Effect.runSync(harness.runtime.refreshWatchedParts(harness.dimensionContext))).not.toThrow()
    } finally {
      await harness.close()
    }
  })

  it('names the container a sideways hopper faces, not the one below it', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      await placeStated(harness, { ...centre, y: centre.y - 1 }, 'dispenser')
      const status = createContainerMachineStatus()
      const hopperId = containerIdAt(harness.dimension, centre)
      const runtime = makeRedstoneContainerRuntime({ ...harness.runtimeContext, containerMachineStatus: status })
      Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))

      runtime.observeHopper(harness.dimension, centre, false)
      expect(status.hopper(hopperId)).toEqual({ powered: false, target: null })

      await placeStated(harness, towards('east'), 'chest')
      runtime.observeHopper(harness.dimension, centre, false)
      expect(status.hopper(hopperId)).toEqual({ powered: false, target: 'chest' })
    } finally {
      await harness.close()
    }
  })

  it('pushes a hopper item out of the side it faces', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      await placeStated(harness, towards('east'), 'chest')
      const slots = [{ ...itemStack('dirt', 1), durability: null }, null, null, null, null]
      await Effect.runPromise(harness.world.inventory.restoreContainerStorage({
        version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
        containers: [{ id: containerIdAt(harness.dimension, centre), kind: 'hopper', slots }],
      }))
      const { runtime } = componentsOf(harness)
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, { elapsedRedstoneTicks: NonNegativeTickCount(1), powered: false }))
      const target = await Effect.runPromise(harness.world.inventory.containerSnapshot(containerIdAt(harness.dimension, towards('east'))))
      expect(target?.slots[0]).toMatchObject({ item: 'dirt', count: 1 })
    } finally {
      await harness.close()
    }
  })

  const hopperId = containerIdAt('overworld', centre)
  const redstoneTick = { elapsedRedstoneTicks: NonNegativeTickCount(1), powered: false }
  const overHopper = { x: PositionAxis(8.5), y: PositionAxis(65), z: PositionAxis(8.5) }
  const drop = (harness: Harness, spawn: Partial<DroppedItemSpawn> = {}) =>
    Effect.runSync(spawnDroppedItems(harness.world.entities, [{ item: 'cobblestone', count: 1, at: overHopper, ...spawn }]))
  const droppedItems = (harness: Harness) => Effect.runSync(harness.world.entities.entities).map(({ behaviour }) => behaviour)
  const slotsAt = (harness: Harness, id: string) => Effect.runSync(harness.world.inventory.containerSnapshot(id))?.slots
  const fillHopper = (harness: Harness, slots: ReadonlyArray<ItemStack | null>) =>
    Effect.runSync(harness.world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id: hopperId, kind: 'hopper', slots: slots.map((stack) => stack === null ? null : { ...stack, durability: null }) }],
    }))

  const ownerIds = {
    player: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitals: GAMEPLAY_VITALS_OWNER_ID,
    entities: GAMEPLAY_ENTITIES_OWNER_ID,
  }

  const makeOwnedHopper = async () => {
    const harness = await makeRuntimeHarness()
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('owned-hopper-test'),
      owners: gameplayOwnerRegistrations(),
      chunkStores: { forDimension: () => harness.world.worldgenChunkStore },
    }))
    const owned = await Effect.runPromise(makeOwnerBackedHost({ coordinator, world: harness.world, ownerIds }))
    const world = { ...harness.world, entities: owned.entityManager }
    const runtime = makeRedstoneContainerRuntime({ ...harness.runtimeContext, world })
    await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
    Effect.runSync(runtime.syncRedstoneSnapshot(harness.dimensionContext))
    return { harness, coordinator, owned, runtime }
  }

  it.each([
    { room: 'all', existing: 0, dimension: 'overworld', remaining: 0, stored: 5 },
    { room: 'some', existing: 62, dimension: 'overworld', remaining: 3, stored: 64 },
    { room: 'none', existing: 64, dimension: 'overworld', remaining: 5, stored: 64 },
    { room: 'another dimension', existing: 0, dimension: 'nether', remaining: 5, stored: 0 },
  ] as const)('conserves owner-backed drops when the hopper has room for $room', async ({ existing, dimension, remaining, stored }) => {
    const { harness, coordinator, owned, runtime } = await makeOwnedHopper()
    try {
      if (existing > 0) fillHopper(harness, [itemStack('cobblestone', existing), ...Array.from({ length: 4 }, () => itemStack('dirt', 64))])
      Effect.runSync(owned.views.player.setDimension(dimension))
      const [spawned] = Effect.runSync(spawnDroppedItems(owned.entityManager, [{ item: 'cobblestone', count: 5, at: overHopper }]))
      Effect.runSync(owned.views.player.setDimension('overworld'))
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      const drops = Effect.runSync(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items
      const entities = Effect.runSync(coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
      expect(drops.map(({ id }) => id)).toEqual(remaining === 0 ? [] : [spawned?.id])
      expect(drops.reduce((sum, drop) => sum + drop.behaviour.count, 0)).toBe(remaining)
      expect(entities.some(({ id }) => id === spawned?.id)).toBe(false)
      const inHopper = (slotsAt(harness, hopperId) ?? []).filter((slot) => slot?.item === 'cobblestone').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)
      expect(inHopper).toBe(stored)
      expect(inHopper - existing).toBe(5 - remaining)
    } finally {
      await harness.close()
    }
  })

  it('does not recreate a collected owner-backed drop in the next gameplay frame', async () => {
    const { harness, coordinator, owned, runtime } = await makeOwnedHopper()
    try {
      const [spawned] = Effect.runSync(spawnDroppedItems(owned.entityManager, [{ item: 'cobblestone', count: 5, at: overHopper }]))
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(slotsAt(harness, hopperId)?.[0]).toMatchObject({ item: 'cobblestone', count: 5 })
      await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        const chunkStores = { forDimension: () => harness.world.worldgenChunkStore }
        const instances = {
          time: yield* makeTimeService(), player: owned.stagePlayer, vehicles: yield* makeVehicleService(),
          entities: owned.entityManager, chunkStore: harness.world.worldgenChunkStore,
          worldWrite: makeWorldWritePortFromCoordinator(coordinator),
          inputContext: yield* Layer.build(InputServiceLayer()),
          redstoneContext: yield* Layer.build(RedstoneWorldRuntimeLayer),
        }
        const gameplayCommit = {
          coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          cropOwnerId: GAMEPLAY_CROPS_OWNER_ID, droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
          entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
          statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID, villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
          brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID, brewingService: yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID),
        }
        const game = yield* composeGame(yield* registerHostModules({
          services: makeHostServiceContext(instances), renderQuality: undefined, draw: NO_DRAW_TARGET, chunkSync: NO_CHUNK_SYNC,
          uiFrameState: yield* makeUiFrameState, simState: yield* makeSimFrameState,
          gameplayState: yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }),
          gameplayCommit,
          markRedstoneDirty: () => {},
          gameplayBlockStateWorld: makeHostGameplayBlockStateWorld({ coordinator, chunkStores, dimensionIds: {
            overworld: Schema.decodeUnknownSync(DimensionIdSchema)('overworld'), nether: Schema.decodeUnknownSync(DimensionIdSchema)('nether'), end: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
          } }),
          isActiveDimension: () => true, poweredRails: new Set(), leverKeyOf: (lever) => JSON.stringify(lever),
          getMountedVehicleId: () => undefined, setMountedVehicleId: () => {}, getVehicleControls: () => ({ throttle: 0, steering: 0 }),
          multiplayer: undefined, sendPortalUseCommand: () => false, isCreativeMode: false,
        }))
        yield* Effect.provide(game.runFrame(DeltaTimeSecs(0.05)), FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }))
      })))
      const drops = Effect.runSync(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items
      expect(drops.some(({ id }) => id === spawned?.id)).toBe(false)
      expect(slotsAt(harness, hopperId)?.[0]).toMatchObject({ item: 'cobblestone', count: 5 })
    } finally {
      await harness.close()
    }
  })

  it('preserves the item total when a partial hopper pickup is saved and reloaded', async () => {
    const { harness, coordinator, owned, runtime } = await makeOwnedHopper()
    try {
      fillHopper(harness, [itemStack('cobblestone', 62), ...Array.from({ length: 4 }, () => itemStack('dirt', 64))])
      Effect.runSync(spawnDroppedItems(owned.entityManager, [{ item: 'cobblestone', count: 5, at: overHopper }]))
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      const sessionWorld = Result.getOrThrow(await initializeSessionWorld({
        loadedSession: Option.none(), initialDimension: 'overworld', worldSeed: 1,
        locateNewWorldSpawn: async () => ({ x: BlockAxis(0), z: BlockAxis(0) }), loadSavedChunks: async () => {},
        makeWorld: async () => ({}), restoreEntities: () => {}, snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
        droppedItemLifetime: createDroppedItemLifetimeTracker(), droppedItemMetadata: new Map(),
        droppedItemMetadataKey: (dimension, id) => `${dimension}:${id}`, droppedItemMetadataFromBehaviour: () => ({}),
      }))
      const ownedState = Effect.runSync(snapshotOwnedSessionState(coordinator, ownerIds, sessionWorld.snapshotEntityRosters))
      const containerStorage = Effect.runSync(harness.world.inventory.containerStorageSnapshot)
      const loaded = await Effect.runPromise(Effect.gen(function* () {
        yield* saveSession({ sessionId: 'owned-hopper', revision: 'r1', metadata: { name: 'owned-hopper', mode: 'survival', difficulty: 'normal' },
          state: { ...sessionState(1), ...ownedState, containerStorage }, chunks: [] })
        return Option.getOrThrow(yield* loadSession('owned-hopper'))
      }).pipe(Effect.provide(InMemoryStorageLayer)))
      const restored = Result.getOrThrow(await initializeSessionWorld({
        loadedSession: Option.some(loaded), initialDimension: 'overworld', worldSeed: 1,
        locateNewWorldSpawn: async () => ({ x: BlockAxis(0), z: BlockAxis(0) }), loadSavedChunks: async () => {},
        makeWorld: ({ seed, chunkSource, dimension }) => Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension, spawnX: 8, spawnZ: 8 })),
        restoreEntities: (world, roster) => { Effect.runSync(world.entities.restore(roster as Parameters<typeof world.entities.restore>[0])) },
        snapshotEntities: (world) => Effect.runSync(world.entities.snapshot),
        droppedItemLifetime: createDroppedItemLifetimeTracker(), droppedItemMetadata: new Map(),
        droppedItemMetadataKey: (dimension, id) => `${dimension}:${id}`, droppedItemMetadataFromBehaviour: () => ({}),
      }))
      const generated = restored.world
      const initial = Result.getOrThrow(gameplayOwnerInitialState(loaded.state, {
        pose: Effect.runSync(generated.player.pose), dimension: 'overworld',
        storage: Effect.runSync(generated.inventory.storageSnapshot), vitals: Effect.runSync(generated.vitals.snapshot),
      }, restored.entities))
      const reopenedCoordinator = await Effect.runPromise(makeWorldCommitCoordinator({
        world: Schema.decodeUnknownSync(WorldIdSchema)('reopened-hopper-test'),
        owners: Result.getOrThrow(gameplayOwnerRegistrations(initial)),
      }))
      Effect.runSync(generated.inventory.restoreContainerStorage(loaded.state.containerStorage))
      const stored = (Effect.runSync(generated.inventory.containerSnapshot(hopperId))?.slots ?? []).filter((slot) => slot?.item === 'cobblestone').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)
      const restoredDrops = Effect.runSync(reopenedCoordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items
      expect(stored).toBe(64)
      expect(restoredDrops).toMatchObject([{ behaviour: { item: 'cobblestone', count: 3 } }])
      expect(stored + restoredDrops.reduce((sum, drop) => sum + drop.behaviour.count, 0)).toBe(67)
    } finally {
      await harness.close()
    }
  })

  it('takes the item dropped on a sideways hopper and passes it on', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      await placeStated(harness, towards('east'), 'chest')
      drop(harness)
      const { runtime } = componentsOf(harness)

      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(droppedItems(harness)).toEqual([])
      expect(slotsAt(harness, hopperId)?.[0]).toMatchObject({ item: 'cobblestone', count: 1 })
      expect(harness.sessionDirtyCalls()).toBeGreaterThan(0)

      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, { ...redstoneTick, elapsedRedstoneTicks: NonNegativeTickCount(4) }))
      expect(slotsAt(harness, containerIdAt('overworld', towards('east')))?.[0]).toMatchObject({ item: 'cobblestone', count: 1 })
    } finally {
      await harness.close()
    }
  })

  it.each([
    { room: 'part of the drop', slots: [itemStack('cobblestone', 62)], left: 3 },
    { room: 'none of the drop', slots: [itemStack('cobblestone', 64)], left: 5 },
  ])('leaves on the ground what does not fit when the hopper has room for $room', async ({ slots, left }) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      fillHopper(harness, [...slots, ...Array.from({ length: 4 }, () => itemStack('dirt', 64))])
      drop(harness, { count: 5 })

      Effect.runSync(componentsOf(harness).runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))

      expect(droppedItems(harness)).toMatchObject([{ item: 'cobblestone', count: left }])
      expect(slotsAt(harness, hopperId)?.[0]).toMatchObject({ item: 'cobblestone', count: 64 })
    } finally {
      await harness.close()
    }
  })

  it('takes one dropped stack per cycle', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      drop(harness, { count: 2 })
      drop(harness, { item: 'dirt' })
      const { runtime } = componentsOf(harness)

      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(droppedItems(harness)).toHaveLength(1)
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(droppedItems(harness)).toHaveLength(1)
    } finally {
      await harness.close()
    }
  })

  it.each([
    { where: 'beside the hopper', at: { ...overHopper, x: PositionAxis(9.01) } },
    { where: 'two blocks above the hopper', at: { ...overHopper, y: PositionAxis(66) } },
    { where: 'under the hopper', at: { ...overHopper, y: PositionAxis(63.9) } },
  ])('leaves an item $where', async ({ at }) => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      drop(harness, { at })
      Effect.runSync(componentsOf(harness).runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(droppedItems(harness)).toHaveLength(1)
    } finally {
      await harness.close()
    }
  })

  it('takes nothing from the ground under a container, in another dimension, or in multiplayer', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      drop(harness)
      for (const overrides of [
        { currentDimension: () => 'nether' as const },
        { isMultiplayer: () => true },
      ]) {
        Effect.runSync(makeRedstoneContainerRuntime({ ...harness.runtimeContext, ...overrides }).applyHopperTransfer(harness.dimension, centre, redstoneTick))
      }
      expect(droppedItems(harness)).toHaveLength(1)

      await placeStated(harness, { ...centre, y: 65 }, 'chest')
      Effect.runSync(harness.runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      expect(droppedItems(harness)).toHaveLength(1)
    } finally {
      await harness.close()
    }
  })

  it('keeps the name, wear and enchantments of an item a hopper takes', async () => {
    const harness = await makeRuntimeHarness()
    try {
      await placeStated(harness, centre, 'hopper', { facing: 'east', enabled: true })
      const enchantments = [{ id: 'mending', level: EnchantmentLevel(1) }] as const
      drop(harness, { item: 'iron_sword', durability: { current: 7, max: 250 }, customName: 'Old sword', enchantments })
      drop(harness, { item: 'iron_sword', durability: { current: 9, max: 250 } })
      const { runtime } = componentsOf(harness)

      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, redstoneTick))
      Effect.runSync(runtime.applyHopperTransfer(harness.dimension, centre, { ...redstoneTick, elapsedRedstoneTicks: NonNegativeTickCount(4) }))

      const [named, plain] = slotsAt(harness, hopperId) ?? []
      expect(named).toMatchObject({ item: 'iron_sword', durability: { current: 7, max: 250 }, components: { enchantments: { 'minecraft:mending': 1 } } })
      expect(plain).toMatchObject({ item: 'iron_sword', durability: { current: 9, max: 250 } })
      expect(harness.runtimeContext.customNames).toEqual(new Map([[`${hopperId}:0`, 'Old sword']]))
    } finally {
      await harness.close()
    }
  })

  const placeDoor = async (harness: Harness, lowerState = {}, upperState = {}) => {
    const lever = towards('west')
    await placeStated(harness, lever, 'lever')
    await placeStated(harness, centre, 'door', { facing: 'north', half: 'lower', hinge: 'left', open: false, powered: false, ...lowerState })
    await placeStated(harness, { ...centre, y: 65 }, 'door', { facing: 'north', half: 'upper', hinge: 'left', open: false, powered: false, ...upperState })
    return lever
  }

  it('opens and closes both halves of a door when only the lower one is powered', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = await placeDoor(harness)
      setLever(harness, lever, true)
      expect((await settleRedstone(harness)).opened.toSorted()).toEqual(['8,64,8', '8,65,8'])
      setLever(harness, lever, false)
      expect((await settleRedstone(harness)).opened).toEqual([])
    } finally {
      await harness.close()
    }
  })

  it('opens the halves of a door saved without states on their own', async () => {
    const harness = await makeRuntimeHarness()
    try {
      const lever = towards('west')
      await placeBlocks(harness, [[lever, 'lever'], [centre, 'door'], [{ ...centre, y: 65 }, 'door']])
      setLever(harness, lever, true)
      expect((await settleRedstone(harness)).opened).toEqual(['8,64,8'])
    } finally {
      await harness.close()
    }
  })

  it.each((['east', 'up'] as const).flatMap((facing) => (['piston', 'sticky_piston'] as const).map((type) => ({ facing, type }))))(
    'a $type facing $facing extends that way and keeps the state of what it pushes',
    async ({ facing, type }) => {
      const harness = await makeRuntimeHarness()
      try {
        const piston = blockPosition(8, 64, 8)
        const [head, beyond] = [pistonCell(piston, facing, 1), pistonCell(piston, facing, 2)]
        await placeStated(harness, piston, type, { facing, extended: false })
        await placeStated(harness, head, 'observer', { facing: 'west', powered: false })
        const { runtime, components } = componentsOf(harness)
        expect(components.find((component) => component.kind === 'piston')).toMatchObject({ pistonFacing: facing, pistonState: 'retracted' })

        runtime.applyPoweredPistonTransition({
          dimension: harness.dimension, piston, facing, kind: 'sticky', state: 'retracted', powered: true,
        })

        expect(await Effect.runPromise(harness.world.chunkStore.getBlockWithState(head))).toMatchObject({
          block: blockIdOf('piston_head'), state: { facing, type: type === 'sticky_piston' ? 'sticky' : 'normal' },
        })
        expect(await Effect.runPromise(harness.world.chunkStore.getBlockWithState(beyond))).toMatchObject({
          block: blockIdOf('observer'), state: { facing: 'west' },
        })
        expect(componentsOf(harness).components.find((component) => component.kind === 'piston'))
          .toMatchObject({ pistonState: 'extended' })
      } finally {
        await harness.close()
      }
    },
  )
})
