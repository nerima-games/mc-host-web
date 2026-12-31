import { markJoinedAtBoot } from '../apps/web/entrypoints/host-multiplayer'
import { mutableState } from '../apps/web/mutable-state'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Ref, Result, Schema } from 'effect'

import { AngleRadians, BlockAxis, blockIdOf, blockPosition, blockTypeOfId, ChunkAxis, chunkCoord, DeltaTimeSecs, EntityHealthPoints, EpochMillis, FixedClockLayer, itemStack, InterpolationFraction, MonotonicTimeSecs, position, PositionAxis, StackCount, VehicleVelocityComponent } from '@nerima-games/mc-kernel'
import { BlockLength, BlocksPerSecond, PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '@nerima-games/mc-physics'
import type { InputAction } from '@nerima-games/mc-render'
import { emptyFurnaceState, ExhaustionAmount, FoodTimerSecs, makeSimFrameState, makeWeatherService, VehicleId, makeCropService, simStages, HungerPoints, type FurnaceState, type SimPhysicsConfig, type Vehicle, type Vitals } from '@nerima-games/mc-sim'
import { BIOMES, CHUNK_HEIGHT, CHUNK_SIZE_XZ, CHUNK_VOLUME, type ChunkSource } from '@nerima-games/mc-worldgen'
import { advanceFishing, cancelFishing, castFishing, enderPearlDisplacement, EnderPearlOutcomeSchema, isDroppedItemBehaviour, makeGameplayFrameState, makeGeneratedWorld, requestEnderPearlThrow, spawnDroppedItems, VOID_DAMAGE_BELOW_Y, type FishingSession, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { PlayerId, PlayerName, WorldId } from '@nerima-games/mx-multiplayer'

import { ChunkRenderFailure } from '../apps/web/chunk-streaming'
import { createHostPhysics, resetHostSimState } from '../apps/web/entrypoints/host-physics'
import { PLAYER_STEP_HEIGHT_M, WALK_SPEED_M_PER_S } from '../apps/web/entrypoints/host-tuning'
import { createDroppedItemLifetimeTracker, DROPPED_ITEM_LIFETIME_SECS } from '../apps/web/dropped-item-lifetime'
import {
  movementInput,
  runTickPlayerMovement as runTickPlayerMovementEffect,
  vitalsChangedByHunger,
} from '../apps/web/tick/player-movement'
import {
  type H5aFishingWater,
  type H5aLastPlayerMove,
  type H5aMovementContext,
  type H5aMovementFrameInput,
} from '../apps/web/tick/h5a-context'
import {
  advancePlayerSwimmingRuntime,
  initialPlayerSwimmingRuntimeState,
} from '../apps/web/player-swimming-runtime'
import { createPlayerUiRuntimeHarness, type PlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const runTickPlayerMovement = (...args: Parameters<typeof runTickPlayerMovementEffect>) => Effect.runSync(runTickPlayerMovementEffect(...args))

const allAirChunkSource: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(Option.getOrThrow(blockIdOf('air'))),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => BIOMES[0]),
})

const cell = <Value,>(initial: Value) => {
  let value = initial
  return {
    state: mutableState(() => value, (next) => { value = next }),
    get: () => value,
  }
}

const makeFrame = (deltaSecs = 0.025): H5aMovementFrameInput => ({
  nowSecs: MonotonicTimeSecs(12),
  deltaSecs: DeltaTimeSecs(deltaSecs),
  dead: false,
  held: () => 0,
})

const makeMultiplayer = (transportState: 'connecting' | 'open' | 'closed', joined = false, limitReason?: string) => {
  const transitions: Array<unknown> = []
  const outbound: Array<unknown> = []
  const player = PlayerId.make('alice')
  const name = PlayerName.make('Alice')
  const runtime = {
    query: { url: 'ws://example.test', player, name },
    host: {
      transitionConnection: (event: unknown) => Effect.sync(() => { transitions.push(event) }),
      enqueueOutbound: (message: unknown) => Effect.sync(() => { outbound.push(message) }),
    },
    transport: {
      state: () => transportState,
      limitReason: () => limitReason,
      isAuthenticated: () => true,
    },
    players: new Map(),
  } as unknown as NonNullable<H5aMovementContext['multiplayer']>
  if (joined) markJoinedAtBoot(runtime)
  return { runtime, transitions, outbound, player, name }
}

const makeHarness = async (multiplayer?: H5aMovementContext['multiplayer']) => {
  const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
    dimension: 'overworld',
    chunkSource: allAirChunkSource,
    spawnX: 0.5,
    spawnZ: 0.5,
  }))
  const simState = await Effect.runPromise(makeSimFrameState)
  const gameplayState = await Effect.runPromise(makeGameplayFrameState)
  const weatherService = await Effect.runPromise(makeWeatherService())
  const weather = Effect.runSync(weatherService.snapshot)
  Effect.runSync(Ref.set(simState.isGrounded, true))

  const pose = {
    feetPosition: position(PositionAxis(1.2), PositionAxis(64.3), PositionAxis(-2.1)),
    yawRadians: 0,
    pitchRadians: 0,
  }
  const swimmingState = cell(initialPlayerSwimmingRuntimeState())
  const fishingSession = cell<FishingSession | undefined>(undefined)
  const fishingWater = cell<H5aFishingWater | undefined>(undefined)
  const selectedHotbarIndex = cell(0)
  const multiplayerHandshakeComplete = cell(false)
  const multiplayerClosed = cell(false)
  const lastPlayerMoveSent = cell<H5aLastPlayerMove | undefined>(undefined)
  const lastPlayerMoveSentAt = cell(Number.NEGATIVE_INFINITY)
  const nextItemUseRequestId = cell(0)
  const inventorySlots: Array<Readonly<{ item: string; count: number }> | undefined> = []
  const canvasAttributes = new Map<string, string>()
  const drainOrder: Array<string> = []
  const damageEvents: Array<Parameters<H5aMovementContext['applyPlayerDamage']>[0]> = []
  const failureEvents: Array<{ readonly message: string; readonly error: unknown }> = []
  const moveToCalls: Array<{ readonly x: number; readonly y: number; readonly z: number }> = []
  const fishingResults: Array<string> = []
  const furnaceRequests: Array<{ readonly requestId: string; readonly state: FurnaceState; readonly deltaSecs: number }> = []
  const droppedItemMetadata = new Map<string, unknown>()
  const droppedItemLifetime = createDroppedItemLifetimeTracker()
  const furnaceStates = new Map<string, { readonly dimension: 'overworld'; readonly position: { readonly x: number; readonly y: number; readonly z: number }; readonly state: FurnaceState }>()
  const deferredFurnaceAdvanceSecs = new Map<string, number>()
  const pendingFurnaceAdvances = new Map<string, string>()
  const multiplayerStatus = { textContent: 'idle', hidden: true }
  const simPhysicsConfig: SimPhysicsConfig = {
    resolve: {
      blockPropertiesAt: () => Result.succeed(null),
      environment: { blockAt: () => Result.succeed(null) },
      halfWidth: PLAYER_HALF_WIDTH,
      halfHeight: PLAYER_HALF_HEIGHT,
      stepHeight: BlockLength(0.6),
    },
    walkSpeed: 2,
    jumpSpeed: 1,
  }

  let mountedVehicleId: string | undefined
  let vehicle: Vehicle | undefined
  let frameRunner: H5aMovementContext['runFrame'] = () => Effect.void
  let chunkRenderFaults: H5aMovementContext['drainChunkRenderFaults'] = () => Effect.void
  let dirtyCount = 0
  let localDeathCount = 0
  let sprintDenied = false
  let presentedSwimmingStateCount = 0
  let pumpedDamageCount = 0

  const context: H5aMovementContext = {
    observeSprintDenied: (denied) => { sprintDenied = denied },
    state: {
      swimmingState: swimmingState.state,
      fishingSession: fishingSession.state,
      fishingWater: fishingWater.state,
      selectedHotbarIndex: selectedHotbarIndex.state,
      multiplayerHandshakeComplete: multiplayerHandshakeComplete.state,
      multiplayerClosed: multiplayerClosed.state,
      lastPlayerMoveSent: lastPlayerMoveSent.state,
      lastPlayerMoveSentAt: lastPlayerMoveSentAt.state,
      nextItemUseRequestId: nextItemUseRequestId.state,
    },
    mountedVehicleId: () => mountedVehicleId,
    vehicleById: (id) => vehicle !== undefined && String(vehicle.id) === id ? vehicle : undefined,
    networkVehicle: () => undefined,
    playerApi: {
      pose: Effect.succeed(pose),
      dimension: Effect.succeed('overworld'),
      moveTo: (position) => Effect.sync(() => { moveToCalls.push(position) }),
    },
    simState,
    isCreativeMode: false,
    currentChunkStore: world.chunkStore,
    blockPosition: (x, y, z) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
    eyeLevelOffset: 1.62,
    blockTypeOfId,
    advanceSwimming: advancePlayerSwimmingRuntime,
    presentSwimmingState: () => { presentedSwimmingStateCount += 1 },
    simPhysicsConfig,
    sprintSpeedMPerSec: 5.612,
    getPlayerMovementSpeedMultiplier: () => Effect.succeed(1.5),
    gameplayState,
    time: world.time,
    weather: { snapshot: Effect.succeed(weather) },
    syncPortalCandidateSnapshots: () => Effect.void,
    setFishingResult: (result) => fishingResults.push(result),
    getOrCreateDimensionChunkContext: () => ({ chunkStore: world.chunkStore }),
    advanceFishing,
    cancelFishing,
    multiplayer,
    multiplayerStatus,
    pumpPlayerDamage: () => { pumpedDamageCount += 1 },
    furnaceStates,
    deferredFurnaceAdvanceSecs,
    pendingFurnaceAdvances,
    requestFurnaceAdvance: (_state, requestId, state, deltaSecs) => Effect.sync(() => {
      furnaceRequests.push({ requestId, state, deltaSecs })
    }),
    drainMultiplayerInbound: () => Effect.sync(() => { drainOrder.push('multiplayer') }),
    drainCraftingInbound: () => drainOrder.push('crafting'),
    drainAnvilInbound: () => drainOrder.push('anvil'),
    drainEnchantingInbound: () => drainOrder.push('enchanting'),
    drainPlayerDamageInbound: () => drainOrder.push('player-damage'),
    runFrame: (deltaSecs) => {
      return Effect.flatMap(frameRunner(deltaSecs), () => Effect.void)
    },
    drainChunkRenderFaults: () => chunkRenderFaults(),
    applyPlayerDamage: (damage) => damageEvents.push(damage),
    failBoot: (message, error) => failureEvents.push({ message, error }),
    markSessionDirty: () => { dirtyCount += 1 },
    handleLocalPlayerDeath: () => { localDeathCount += 1 },
    canvas: { setAttribute: (name, value) => { canvasAttributes.set(name, value) } },
    world: {
      inventory: { storageSnapshot: Effect.succeed({ inventory: { slots: inventorySlots } }) },
      vitals: world.vitals,
      entities: world.entities,
    },
    currentChunkContext: () => ({ dimension: 'overworld' }),
    droppedItemLifetime,
    droppedItemMetadata,
    droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
    isDroppedItemBehaviour,
  }

  return {
    context,
    world,
    simState,
    pose,
    swimmingState,
    fishingSession,
    fishingWater,
    selectedHotbarIndex,
    multiplayerHandshakeComplete,
    multiplayerClosed,
    lastPlayerMoveSent,
    lastPlayerMoveSentAt,
    nextItemUseRequestId,
    inventorySlots,
    canvasAttributes,
    drainOrder,
    damageEvents,
    failureEvents,
    moveToCalls,
    fishingResults,
    furnaceRequests,
    droppedItemMetadata,
    droppedItemLifetime,
    furnaceStates,
    deferredFurnaceAdvanceSecs,
    pendingFurnaceAdvances,
    multiplayerStatus,
    setMountedVehicleId: (value: string | undefined) => { mountedVehicleId = value },
    setVehicle: (value: Vehicle | undefined) => { vehicle = value },
    setFrameRunner: (value: H5aMovementContext['runFrame']) => { frameRunner = value },
    setChunkRenderFaults: (value: H5aMovementContext['drainChunkRenderFaults']) => { chunkRenderFaults = value },
    dirtyCount: () => dirtyCount,
    localDeathCount: () => localDeathCount,
    sprintDenied: () => sprintDenied,
    presentedSwimmingStateCount: () => presentedSwimmingStateCount,
    pumpedDamageCount: () => pumpedDamageCount,
  }
}

describe('tick player movement input', () => {
  it('keeps forward and strafe axes independent', () => {
    const pressed: Partial<Record<InputAction, number>> = {
      moveForward: 1,
      moveBackward: 0,
      moveRight: 0,
      moveLeft: 1,
    }

    expect(movementInput(false, (action) => pressed[action] ?? 0)).toEqual({ forward: 1, strafe: -1 })
  })

  it('suppresses walking input while mounted', () => {
    expect(movementInput(true, () => 1)).toEqual({ forward: 0, strafe: 0 })
  })
})

describe('tick player movement abilities', () => {
  it('sprints at hunger 7 but not at hunger 6', async () => {
    const harness = await makeHarness()
    const frame: H5aMovementFrameInput = {
      ...makeFrame(),
      held: (action) => action === 'moveForward' || action === 'sprint' ? 1 : 0,
    }
    const vitals = Effect.runSync(harness.world.vitals.snapshot)
    Effect.runSync(harness.world.vitals.restore({ ...vitals, hungerPoints: HungerPoints(6) }))
    expect(runTickPlayerMovement(harness.context, frame)?.sprinting).toBe(false)
    expect(harness.sprintDenied()).toBe(true)
    Effect.runSync(harness.world.vitals.restore({ ...vitals, hungerPoints: HungerPoints(7) }))
    expect(runTickPlayerMovement(harness.context, frame)?.sprinting).toBe(true)
    expect(harness.sprintDenied()).toBe(false)
  })

  it('does not sprint while sneaking', async () => {
    const harness = await makeHarness()
    const sprintWith = (actions: ReadonlyArray<InputAction>) => runTickPlayerMovement(harness.context, {
      ...makeFrame(),
      held: (action) => actions.includes(action) ? 1 : 0,
    })?.sprinting

    expect(sprintWith(['moveForward', 'sprint'])).toBe(true)
    expect(sprintWith(['moveForward', 'sprint', 'sneak'])).toBe(false)
    expect(Effect.runSync(Ref.get(harness.simState.sneakIntent))).toBe(true)
  })

  it('allows flight in creative mode', async () => {
    const harness = await makeHarness()

    runTickPlayerMovement({ ...harness.context, isCreativeMode: true }, makeFrame())

    expect(Effect.runSync(Ref.get(harness.simState.flightAllowed))).toBe(true)
  })
})

describe('tick player movement walking speed', () => {
  it('walks over flat ground at the reference steady speed', async () => {
    const harness = await makeHarness()
    const { world, simState } = harness
    Effect.runSync(world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
      for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
        Effect.runSync(world.chunkStore.setBlock(blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), stone))
      }
    }
    Effect.runSync(world.player.moveTo(position(PositionAxis(8.5), PositionAxis(64), PositionAxis(14.5))))
    const crops = await Effect.runPromise(makeCropService())
    const stages = simStages(simState, world.time, world.player, crops)
    const context: H5aMovementContext = {
      ...harness.context,
      playerApi: world.player,
      simPhysicsConfig: createHostPhysics(world.chunkStore, {
        stepHeight: PLAYER_STEP_HEIGHT_M,
        walkSpeed: WALK_SPEED_M_PER_S,
        jumpSpeed: 1,
        openBelowWorld: true,
      }).simPhysicsConfig,
      getPlayerMovementSpeedMultiplier: () => Effect.succeed(1),
      runFrame: (deltaSecs) => Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true }).pipe(
        Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) })),
      ),
    }
    const frame: H5aMovementFrameInput = { ...makeFrame(0.05), held: (action) => action === 'moveForward' ? 1 : 0 }
    const walkOneSecond = () => {
      for (let tick = 0; tick < 20; tick += 1) runTickPlayerMovement(context, frame)
      return Effect.runSync(world.player.pose).feetPosition
    }

    const start = walkOneSecond()
    const end = walkOneSecond()

    expect(start.z - end.z).toBeCloseTo(4.317, 3)
  })

  it('walks at a fraction of the speed through cobweb', async () => {
    const harness = await makeHarness()
    const { world, simState } = harness
    Effect.runSync(world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
      for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
        Effect.runSync(world.chunkStore.setBlock(blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), Option.getOrThrow(blockIdOf('stone'))))
        Effect.runSync(world.chunkStore.setBlock(blockPosition(BlockAxis(x), BlockAxis(64), BlockAxis(z)), Option.getOrThrow(blockIdOf('cobweb'))))
      }
    }
    Effect.runSync(world.player.moveTo(position(PositionAxis(8.5), PositionAxis(64), PositionAxis(14.5))))
    const crops = await Effect.runPromise(makeCropService())
    const stages = simStages(simState, world.time, world.player, crops)
    const context: H5aMovementContext = {
      ...harness.context,
      playerApi: world.player,
      simPhysicsConfig: createHostPhysics(world.chunkStore, {
        stepHeight: PLAYER_STEP_HEIGHT_M,
        walkSpeed: WALK_SPEED_M_PER_S,
        jumpSpeed: 1,
        openBelowWorld: true,
      }).simPhysicsConfig,
      getPlayerMovementSpeedMultiplier: () => Effect.succeed(1),
      runFrame: (deltaSecs) => Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true }).pipe(
        Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) })),
      ),
    }
    const frame: H5aMovementFrameInput = { ...makeFrame(0.05), held: (action) => action === 'moveForward' ? 1 : 0 }

    for (let tick = 0; tick < 20; tick += 1) runTickPlayerMovement(context, frame)

    const walked = 14.5 - Effect.runSync(world.player.pose).feetPosition.z
    expect(walked).toBeGreaterThan(0)
    expect(walked).toBeLessThan(WALK_SPEED_M_PER_S / 2)
  })
})

describe('tick player movement while a pearl is in flight', () => {
  it.each([
    { movement: 'walking', y: 64, forward: 1, fallSpeed: 0 },
    { movement: 'falling', y: 80, forward: 0, fallSpeed: 10 },
  ])('keeps a $movement player where the pearl was thrown until it lands', async ({ y, forward, fallSpeed }) => {
    const harness = await makeHarness()
    const { world, simState } = harness
    Effect.runSync(world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    for (let z = 8; z < CHUNK_SIZE_XZ; z += 1) {
      Effect.runSync(world.chunkStore.setBlock(blockPosition(BlockAxis(8), BlockAxis(63), BlockAxis(z)), Option.getOrThrow(blockIdOf('stone'))))
    }
    const thrownFrom = position(PositionAxis(8.5), PositionAxis(y), PositionAxis(14.5))
    Effect.runSync(world.player.moveTo(thrownFrom))
    Effect.runSync(Ref.set(simState.velocity, { x: BlocksPerSecond(0), y: BlocksPerSecond(-fallSpeed), z: BlocksPerSecond(0) }))
    const stages = simStages(simState, world.time, world.player, await Effect.runPromise(makeCropService()))
    const context: H5aMovementContext = {
      ...harness.context,
      playerApi: world.player,
      simPhysicsConfig: createHostPhysics(world.chunkStore, {
        stepHeight: PLAYER_STEP_HEIGHT_M,
        walkSpeed: WALK_SPEED_M_PER_S,
        jumpSpeed: 1,
        openBelowWorld: true,
      }).simPhysicsConfig,
      runFrame: (deltaSecs) => Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true }).pipe(
        Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) })),
      ),
    }
    const step = () => {
      runTickPlayerMovement(context, { ...makeFrame(0.05), held: (action) => action === 'moveForward' ? forward : 0 })
      return Effect.runSync(world.player.pose).feetPosition
    }

    Effect.runSync(requestEnderPearlThrow(harness.context.gameplayState, {
      requestId: 'item-use-1',
      inventory: { mode: 'survival', slotIndex: 0 },
      dirX: 0, dirY: 0, dirZ: -1, hitDistance: 8,
    }))
    expect(step()).toEqual(thrownFrom)

    Effect.runSync(Ref.set(harness.context.gameplayState.pendingPearlThrows, []))
    expect(step()).not.toEqual(thrownFrom)
    expect(harness.failureEvents).toEqual([])
  })
})

describe('tick player movement below the world', () => {
  const hostPhysicsIn = async (openBelowWorld: boolean) => {
    const harness = await makeHarness()
    Effect.runSync(harness.world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const { simPhysicsConfig } = createHostPhysics(harness.world.chunkStore, {
      stepHeight: PLAYER_STEP_HEIGHT_M,
      walkSpeed: WALK_SPEED_M_PER_S,
      jumpSpeed: 1,
      openBelowWorld,
    })
    return { harness, simPhysicsConfig }
  }

  const fallForTenSeconds = async (openBelowWorld: boolean) => {
    const { harness, simPhysicsConfig } = await hostPhysicsIn(openBelowWorld)
    const { world, simState } = harness
    Effect.runSync(world.player.moveTo(position(PositionAxis(8.5), PositionAxis(15), PositionAxis(8.5))))
    const stages = simStages(simState, world.time, world.player, await Effect.runPromise(makeCropService()))
    const context: H5aMovementContext = {
      ...harness.context,
      playerApi: world.player,
      simPhysicsConfig,
      runFrame: (deltaSecs) => Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true }).pipe(
        Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) })),
      ),
    }
    for (let tick = 0; tick < 200; tick += 1) runTickPlayerMovement(context, makeFrame(0.05))
    expect(harness.failureEvents).toEqual([])
    return Effect.runSync(world.player.pose).feetPosition.y
  }

  it('falls past the height where the void deals damage', async () => {
    expect(await fallForTenSeconds(true)).toBeLessThan(VOID_DAMAGE_BELOW_Y)
  })

  it('stands on the bottom of the world when the space below it is closed', async () => {
    expect(await fallForTenSeconds(false)).toBeCloseTo(0, 3)
  })

  it.each([
    ['below the world', 8, -1, true, false],
    ['below the world while it is closed', 8, -1, false, true],
    ['above the height limit', 8, CHUNK_HEIGHT, true, true],
    ['in a chunk that is not loaded', 8 + CHUNK_SIZE_XZ * 4, 64, true, true],
  ])('collides with a cell %s: x %i, y %i', async (_case, x, y, openBelowWorld, solid) => {
    const { simPhysicsConfig } = await hostPhysicsIn(openBelowWorld)
    const properties = Result.getOrThrow(simPhysicsConfig.resolve.blockPropertiesAt(BlockAxis(x), BlockAxis(y), BlockAxis(8)))
    expect(properties?.collisionShape).toBe(solid ? 'full' : undefined)
  })
})

describe('tick player movement hunger outcome', () => {
  // The survival-hunger stage ticks the vitals owner inside `runFrame`, so the
  // death and save marking the host tick used to report are read across it.
  it('handles a death the frame caused and marks the session dirty', async () => {
    const harness = await makeHarness()
    const { world } = harness
    harness.setFrameRunner(() => Effect.flatMap(world.vitals.snapshot, (vitals) =>
      world.vitals.restore({ ...vitals, healthPoints: EntityHealthPoints(0) })))

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.localDeathCount()).toBe(1)
    expect(harness.dirtyCount()).toBe(1)
  })

  it('does not report a death for a player who was already dead before the frame', async () => {
    const harness = await makeHarness()
    const { world } = harness
    const vitals = Effect.runSync(world.vitals.snapshot)
    Effect.runSync(world.vitals.restore({ ...vitals, healthPoints: EntityHealthPoints(0) }))

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.localDeathCount()).toBe(0)
    expect(harness.dirtyCount()).toBe(0)
  })

  it('leaves death and saving to the server in multiplayer', async () => {
    const harness = await makeHarness(makeMultiplayer('open').runtime)
    const { world } = harness
    harness.setFrameRunner(() => Effect.flatMap(world.vitals.snapshot, (vitals) =>
      world.vitals.restore({ ...vitals, healthPoints: EntityHealthPoints(0) })))

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.localDeathCount()).toBe(0)
  })

  it('counts a completed food tick but not the food timer advancing alone', async () => {
    const harness = await makeHarness()
    const before = Effect.runSync(harness.world.vitals.snapshot)
    const timerAdvanced = { ...before, foodTimerSecs: FoodTimerSecs(before.foodTimerSecs + 0.5) }

    expect(vitalsChangedByHunger(before, before)).toBe(false)
    expect(vitalsChangedByHunger(before, timerAdvanced)).toBe(false)
    expect(vitalsChangedByHunger(timerAdvanced, before)).toBe(true)
    expect(vitalsChangedByHunger(before, { ...before, exhaustion: ExhaustionAmount(before.exhaustion + 0.1) })).toBe(true)
    expect(vitalsChangedByHunger(before, { ...before, healthPoints: EntityHealthPoints(before.healthPoints - 1) })).toBe(true)
  })
})

describe('save status while the hunger tick runs', () => {
  // A flush spans several frames, and each frame of sprinting or swimming adds exhaustion.
  const statusAfterFlushDuring = async (change: (vitals: Vitals) => Partial<Vitals>) => {
    const harness = await makeHarness()
    harness.setFrameRunner(() => Effect.gen(function* () {
      const vitals = yield* harness.world.vitals.snapshot
      yield* harness.world.vitals.restore({ ...vitals, ...change(vitals) })
    }).pipe(Effect.orDie))
    const ui: PlayerUiRuntimeHarness = createPlayerUiRuntimeHarness({
      saveSession: async () => {
        const captured = ui.state.dirtyGeneration
        runTickPlayerMovement({ ...harness.context, markSessionDirty: ui.runtime.markSessionDirty }, makeFrame())
        ui.state.savedGeneration = captured
      },
    })
    ui.runtime.markSessionDirty()
    await ui.runtime.requestFlush()
    expect(ui.state.dirtyGeneration).toBeGreaterThan(ui.state.savedGeneration)
    return ui.elements.body.getAttribute('data-session-persistence')
  }

  const exhausting = (perFrame: number) => (vitals: Vitals) => ({
    exhaustion: ExhaustionAmount(vitals.exhaustion + perFrame),
    foodTimerSecs: FoodTimerSecs(vitals.foodTimerSecs + 0.025),
  })

  it.each([
    ['sprinting', 0.1 * 5.612 * 0.025],
    ['swimming horizontally', 0.01 * 2 * 0.025],
  ])('reports saved while the player keeps %s', async (_movement, perFrame) => {
    await expect(statusAfterFlushDuring(exhausting(perFrame))).resolves.toBe('saved')
  })

  it.each([
    ['health', (vitals: Vitals) => ({ healthPoints: EntityHealthPoints(vitals.healthPoints - 1) })],
    ['hunger', (vitals: Vitals) => ({ hungerPoints: HungerPoints(vitals.hungerPoints - 1) })],
  ])('stays dirty when %s changes during the flush', async (_value, change) => {
    await expect(statusAfterFlushDuring(change)).resolves.toBe('dirty')
  })
})

describe('tick player movement branches', () => {
  it('propagates an invalid time fraction before running the frame', async () => {
    const harness = await makeHarness()
    let framesRun = 0
    harness.setFrameRunner(() => Effect.sync(() => { framesRun += 1 }))
    const invalidTime = InterpolationFraction.result(6000)
    expect(Result.isFailure(invalidTime)).toBe(true)
    const result = Effect.runSync(Effect.result(runTickPlayerMovementEffect({
      ...harness.context,
      time: { timeOfDay: Effect.fromResult(invalidTime) },
    }, makeFrame())))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result) && Result.isFailure(invalidTime)) {
      expect(result.failure).toBe(invalidTime.failure)
    }
    expect(framesRun).toBe(0)
  })

  it('swims while submerged and applies fixed drowning damage', async () => {
    const harness = await makeHarness()
    const { world, pose, swimmingState, context, simState } = harness
    swimmingState.state.set({
      ...initialPlayerSwimmingRuntimeState(),
      oxygenSecs: 0.5,
      drowningElapsedSecs: 0.75,
    })
    await Effect.runPromise(world.worldgenChunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(-1))))
    for (const y of [64, 65]) {
      const position = blockPosition(BlockAxis(1), BlockAxis(y), BlockAxis(-3))
      await Effect.runPromise(world.worldgenChunkStore.setBlock(position, Option.getOrThrow(blockIdOf('water'))))
      await Effect.runPromise(world.chunkStore.setBlock(position, Option.getOrThrow(blockIdOf('water'))))
    }

    runTickPlayerMovement(context, makeFrame(1))

    expect(swimmingState.get()).toMatchObject({
      active: true,
      fullySubmerged: true,
      oxygenSecs: 0,
      drowningElapsedSecs: 0.75,
    })
    expect(Effect.runSync(Ref.get(simState.movementIntent))).toEqual({ forward: 0, strafe: 0 })
    expect(harness.damageEvents).toEqual([{ amount: 2, cause: 'drowning' }])
    expect(harness.dirtyCount()).toBe(1)
    expect(harness.presentedSwimmingStateCount()).toBe(1)
    expect(pose.feetPosition).toEqual({ x: 1.2, y: 64.3, z: -2.1 })
  })

  it('stops a rising swimmer under a solid block', async () => {
    const harness = await makeHarness()
    const { world, context, moveToCalls, swimmingState } = harness
    // Fast enough to cross the gap to the stone in one frame.
    swimmingState.state.set({ ...initialPlayerSwimmingRuntimeState(), active: true, velocity: { x: 0, y: 8, z: 0 } })
    await Effect.runPromise(world.worldgenChunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(-1))))
    for (const [y, block] of [[64, 'water'], [65, 'water'], [67, 'stone']] as const) {
      const at = blockPosition(BlockAxis(1), BlockAxis(y), BlockAxis(-3))
      await Effect.runPromise(world.worldgenChunkStore.setBlock(at, Option.getOrThrow(blockIdOf(block))))
      await Effect.runPromise(world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(block))))
    }
    const simPhysicsConfig = createHostPhysics(world.chunkStore, {
      stepHeight: PLAYER_STEP_HEIGHT_M,
      walkSpeed: WALK_SPEED_M_PER_S,
      jumpSpeed: 1,
      openBelowWorld: true,
    }).simPhysicsConfig

    runTickPlayerMovement({ ...context, simPhysicsConfig }, { ...makeFrame(0.25), held: (action) => action === 'jump' ? 1 : 0 })

    expect(moveToCalls).toHaveLength(1)
    expect(moveToCalls[0]?.y).toBeCloseTo(67 - 2 * PLAYER_HALF_HEIGHT, 3)
  })

  it.each(['swimming', 'mounted'])('preserves a pearl destination committed during a %s frame', async (mode) => {
    const harness = await makeHarness()
    const displacement = enderPearlDisplacement(0, 0, -1, 8)
    expect(displacement).toBeDefined()
    const pearl = Schema.decodeUnknownSync(EnderPearlOutcomeSchema)({ displacement, damage: undefined })
    const destination = position(
      PositionAxis(harness.pose.feetPosition.x + pearl.displacement.x),
      PositionAxis(harness.pose.feetPosition.y + pearl.displacement.y),
      PositionAxis(harness.pose.feetPosition.z + pearl.displacement.z),
    )
    let currentPose = harness.pose
    const overlayMoves: Array<typeof destination> = []
    const context: H5aMovementContext = {
      ...harness.context,
      playerApi: {
        ...harness.context.playerApi,
        pose: Effect.sync(() => currentPose),
        moveTo: (feetPosition) => Effect.sync(() => {
          overlayMoves.push(feetPosition)
          currentPose = { ...currentPose, feetPosition }
        }),
      },
    }
    if (mode === 'swimming') {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(-1))))
      for (const y of [64, 65]) {
        Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(BlockAxis(1), BlockAxis(y), BlockAxis(-3)), Option.getOrThrow(blockIdOf('water'))))
      }
    } else {
      harness.setMountedVehicleId('v:1')
      harness.setVehicle({
        id: VehicleId('v:1'), type: 'boat', dimension: 'overworld',
        position: position(PositionAxis(4.5), PositionAxis(66), PositionAxis(-3.25)),
        velocity: { x: VehicleVelocityComponent(0), y: VehicleVelocityComponent(0), z: VehicleVelocityComponent(0) },
        yawRadians: AngleRadians(0),
      })
    }
    harness.setFrameRunner(() => Effect.gen(function* () {
      currentPose = { ...currentPose, feetPosition: destination }
      yield* Ref.update(harness.context.gameplayState.enderPearlOutcomes, (outcomes) => [...outcomes, pearl])
    }))

    runTickPlayerMovement(context, makeFrame())

    expect(Effect.runSync(context.playerApi.pose).feetPosition).toEqual(destination)
    expect(overlayMoves).toEqual([])
    expect(Effect.runSync(Ref.get(harness.context.gameplayState.enderPearlOutcomes))).toEqual([pearl])
    if (mode === 'swimming') expect(harness.swimmingState.get().active).toBe(true)
  })

  it.each(['swimming', 'mounted'])('keeps normal %s movement when a pearl outcome is stale', async (mode) => {
    const harness = await makeHarness()
    const displacement = enderPearlDisplacement(0, 0, -1, 8)
    const stale = Schema.decodeUnknownSync(EnderPearlOutcomeSchema)({ displacement, damage: undefined })
    Effect.runSync(Ref.set(harness.context.gameplayState.enderPearlOutcomes, [stale]))
    const vehiclePosition = position(PositionAxis(4.5), PositionAxis(66), PositionAxis(-3.25))
    if (mode === 'swimming') {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(-1))))
      for (const y of [64, 65]) {
        Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(BlockAxis(1), BlockAxis(y), BlockAxis(-3)), Option.getOrThrow(blockIdOf('water'))))
      }
    } else {
      harness.setMountedVehicleId('v:1')
      harness.setVehicle({
        id: VehicleId('v:1'), type: 'boat', dimension: 'overworld', position: vehiclePosition,
        velocity: { x: VehicleVelocityComponent(0), y: VehicleVelocityComponent(0), z: VehicleVelocityComponent(0) },
        yawRadians: AngleRadians(0),
      })
    }

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.moveToCalls).toHaveLength(1)
    if (mode === 'mounted') expect(harness.moveToCalls[0]).toEqual(vehiclePosition)
    expect(Effect.runSync(Ref.get(harness.context.gameplayState.enderPearlOutcomes))).toEqual([stale])
  })

  it('clears a fishing session with the fixed lost-water result', async () => {
    const harness = await makeHarness()
    const cast = castFishing({
      ...Result.getOrThrow(itemStack('fishing_rod', StackCount(1))),
      durability: { current: 64, max: 64 },
    }, { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true }, {
      wait: 0.25,
      category: 0.5,
      item: 0.75,
    })
    expect(cast._tag).toBe('Cast')
    if (cast._tag !== 'Cast') return
    harness.inventorySlots.push({ item: 'fishing_rod', count: 1 })
    harness.fishingSession.state.set(cast.session)
    harness.fishingWater.state.set({
      dimension: 'overworld',
      position: { x: 8, y: 64, z: 8 },
    })

    runTickPlayerMovement(harness.context, makeFrame(0.25))

    expect(harness.fishingSession.get()).toBeUndefined()
    expect(harness.fishingWater.get()).toBeUndefined()
    expect(harness.fishingResults).toEqual(['lost-water'])
  })

  it('does not join again when boot already joined, and still completes the handshake', async () => {
    const multiplayer = makeMultiplayer('open', true)
    const harness = await makeHarness(multiplayer.runtime)

    runTickPlayerMovement(harness.context, makeFrame(0.025))

    expect(multiplayer.transitions).toEqual([])
    expect(multiplayer.outbound).toEqual([])
    expect(harness.multiplayerHandshakeComplete.get()).toBe(true)
  })

  it('completes the multiplayer handshake and emits the fixed join state', async () => {
    const multiplayer = makeMultiplayer('open')
    const harness = await makeHarness(multiplayer.runtime)

    runTickPlayerMovement(harness.context, makeFrame(0.025))

    const worldId = WorldId.make('overworld')
    expect(multiplayer.transitions).toEqual([{
      _tag: 'HandshakeSucceeded',
      player: multiplayer.player,
      world: worldId,
    }])
    expect(multiplayer.outbound).toEqual([{
      _tag: 'PlayerJoin',
      player: multiplayer.player,
      name: multiplayer.name,
      at: { x: 1.2, y: 64.3, z: -2.1 },
    }])
    expect(harness.multiplayerHandshakeComplete.get()).toBe(true)
    expect(harness.canvasAttributes.get('data-multiplayer-connection')).toBe('connected')
    expect(harness.canvasAttributes.get('data-multiplayer-player-count')).toBe('1')
    expect(harness.multiplayerStatus).toEqual({ textContent: 'Connected as Alice', hidden: false })
    expect(harness.lastPlayerMoveSent.get()).toEqual({
      world: worldId,
      at: { x: 1.2, y: 64.3, z: -2.1 },
      facing: { yawRadians: 0, pitchRadians: 0 },
    })
    expect(harness.lastPlayerMoveSentAt.get()).toBe(12)
    expect(harness.pumpedDamageCount()).toBe(1)
  })

  it('records a closed multiplayer peer and drains inbound work in fixed order', async () => {
    const multiplayer = makeMultiplayer('closed')
    const harness = await makeHarness(multiplayer.runtime)

    runTickPlayerMovement(harness.context, makeFrame())

    expect(multiplayer.transitions).toEqual([{ _tag: 'PeerClosed' }])
    expect(harness.multiplayerClosed.get()).toBe(true)
    expect(harness.canvasAttributes.get('data-multiplayer-connection')).toBe('closed')
    expect(harness.multiplayerStatus).toEqual({ textContent: 'Multiplayer connection closed.', hidden: false })
    expect(harness.drainOrder).toEqual(['multiplayer', 'crafting', 'anvil', 'enchanting', 'player-damage'])
  })

  it('keeps the player-limit reason after the next tick', async () => {
    const multiplayer = makeMultiplayer('closed', false, 'Too many multiplayer players.')
    const harness = await makeHarness(multiplayer.runtime)
    harness.multiplayerStatus.textContent = 'Too many multiplayer players.'
    harness.multiplayerStatus.hidden = false

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.multiplayerStatus.textContent).toBe('Too many multiplayer players.')
  })

  it('requests furnace progress with deferred time and a stable request id', async () => {
    const harness = await makeHarness()
    const key = 'overworld:0,64,0'
    const state = Result.getOrThrow(emptyFurnaceState())
    harness.furnaceStates.set(key, { dimension: 'overworld', position: { x: 0, y: 64, z: 0 }, state })
    harness.deferredFurnaceAdvanceSecs.set(key, 0.125)

    runTickPlayerMovement(harness.context, makeFrame(0.375))

    expect(harness.furnaceRequests).toEqual([{ requestId: 'furnace-advance-1', state, deltaSecs: 0.5 }])
    expect(harness.nextItemUseRequestId.get()).toBe(1)
    expect(harness.pendingFurnaceAdvances.get('furnace-advance-1')).toBe(key)
    expect(harness.deferredFurnaceAdvanceSecs.has(key)).toBe(false)
  })

  it.each(['open', 'closed'] as const)('does not queue furnace advances in multiplayer while the transport is %s', async (transportState) => {
    const multiplayer = makeMultiplayer(transportState)
    const harness = await makeHarness(multiplayer.runtime)
    const key = 'overworld:0,64,0'
    harness.furnaceStates.set(key, { dimension: 'overworld', position: { x: 0, y: 64, z: 0 }, state: Result.getOrThrow(emptyFurnaceState()) })
    runTickPlayerMovement(harness.context, makeFrame(0.375))
    expect(harness.furnaceRequests).toEqual([])
    expect(harness.pendingFurnaceAdvances.size).toBe(0)
    expect(harness.deferredFurnaceAdvanceSecs.size).toBe(0)
  })

  it('reports a frame defect and stops before returning a movement result', async () => {
    const harness = await makeHarness()
    harness.setFrameRunner(() => Effect.die(new Error('fixture frame defect')))

    const result = runTickPlayerMovement(harness.context, makeFrame())

    expect(result).toBeUndefined()
    expect(harness.failureEvents).toHaveLength(1)
    expect(harness.failureEvents[0]?.message).toBe('a frame stage defected')
    expect(harness.failureEvents[0]?.error).toMatchObject({ reasons: [{ _tag: 'Die', defect: { message: 'fixture frame defect' } }] })
  })

  it('returns chunk render faults drained after the frame as a typed failure', async () => {
    const harness = await makeHarness()
    const events: Array<string> = []
    const failure = new ChunkRenderFailure({
      faults: [{
        dimension: 'overworld',
        fault: {
          _tag: 'ChunkRenderFault',
          chunk: chunkCoord(ChunkAxis(0), ChunkAxis(0)),
          error: { _tag: 'ChunkMeshGeometryInputFailure', field: 'fluids' },
          occurrences: 1,
        },
      }],
    })
    harness.setFrameRunner(() => Effect.sync(() => { events.push('frame') }))
    harness.setChunkRenderFaults(() => Effect.andThen(Effect.sync(() => { events.push('drain') }), Effect.fail(failure)))

    const result = Effect.runSync(Effect.result(runTickPlayerMovementEffect(harness.context, makeFrame())))

    expect(result).toEqual(Result.fail(failure))
    expect(events).toEqual(['frame', 'drain'])
    expect(harness.failureEvents).toEqual([])
  })

  it('repositions a mounted player from the vehicle pose after the frame', async () => {
    const harness = await makeHarness()
    const vehicleId = VehicleId('v:1')
    const before: Vehicle = {
      id: vehicleId,
      type: 'boat',
      dimension: 'overworld',
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      velocity: { x: VehicleVelocityComponent(0), y: VehicleVelocityComponent(0), z: VehicleVelocityComponent(0) },
      yawRadians: AngleRadians(0),
    }
    const after: Vehicle = {
      ...before,
      position: position(PositionAxis(4.5), PositionAxis(66), PositionAxis(-3.25)),
    }
    harness.setMountedVehicleId('v:1')
    harness.setVehicle(before)
    harness.setFrameRunner(() => {
      harness.setVehicle(after)
      return Effect.void
    })

    runTickPlayerMovement(harness.context, makeFrame())

    expect(harness.moveToCalls).toEqual([{ x: 4.5, y: 66, z: -3.25 }])
    expect(Effect.runSync(Ref.get(harness.simState.movementIntent))).toEqual({ forward: 0, strafe: 0 })
    expect(Effect.runSync(Ref.get(harness.simState.jumpIntent))).toBe(false)
    expect(Option.isNone(Effect.runSync(Ref.get(harness.simState.physicsConfig)))).toBe(true)
  })

  it('keeps the rider of a server vehicle at the position the server last sent', async () => {
    const harness = await makeHarness()
    let at = position(PositionAxis(0), PositionAxis(64), PositionAxis(0))
    harness.setFrameRunner(() => {
      at = position(PositionAxis(4.5), PositionAxis(66), PositionAxis(-3.25))
      return Effect.void
    })

    runTickPlayerMovement({ ...harness.context, networkVehicle: () => ({ id: 'boat', position: at }) }, makeFrame())

    expect(harness.moveToCalls).toEqual([{ x: 4.5, y: 66, z: -3.25 }])
    expect(Effect.runSync(Ref.get(harness.simState.movementIntent))).toEqual({ forward: 0, strafe: 0 })
  })

  it('asks for a save once when an item appears in the world', async () => {
    const harness = await makeHarness()
    await Effect.runPromise(spawnDroppedItems(harness.world.entities, [{
      item: 'stone',
      count: 1,
      at: harness.pose.feetPosition,
    }]))

    runTickPlayerMovement(harness.context, makeFrame(0.05))
    expect(harness.dirtyCount()).toBe(1)
    runTickPlayerMovement(harness.context, makeFrame(0.05))
    expect(harness.dirtyCount()).toBe(1)
  })

  it('despawns a dropped item at its fixed lifetime and removes metadata', async () => {
    const harness = await makeHarness()
    const spawned = await Effect.runPromise(spawnDroppedItems(harness.world.entities, [{
      item: 'stone',
      count: 1,
      at: harness.pose.feetPosition,
    }]))
    const entity = spawned[0]
    expect(entity).toBeDefined()
    if (entity === undefined) return
    const entityId = String(entity.id)
    const metadataKey = `overworld:${entityId}`
    harness.droppedItemMetadata.set(metadataKey, { customName: 'test item' })
    harness.droppedItemLifetime.restore('overworld', [{ entityId, elapsedSecs: 0 }])

    runTickPlayerMovement(harness.context, makeFrame(DROPPED_ITEM_LIFETIME_SECS))

    expect(Effect.runSync(harness.world.entities.entities)).toEqual([])
    expect(harness.droppedItemMetadata.has(metadataKey)).toBe(false)
    expect(harness.dirtyCount()).toBe(1)
    expect(harness.droppedItemLifetime.elapsed('overworld', entityId)).toBe(0)
  })
})

describe('host simulation reset', () => {
  it('restarts every damage cycle and the bow', async () => {
    const world = await Effect.runPromise(makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const restarted: Array<string> = []
    resetHostSimState({
      resetBowUse: () => { restarted.push('bow') },
      resetEnvironmentalContactDamage: () => { restarted.push('contact') },
      resetVoidDamage: () => { restarted.push('void') },
      resetSuffocationDamage: () => { restarted.push('suffocation') },
      pendingMiningToolDamage: [],
      pendingBlockBreakConfirmations: [],
      simState: await Effect.runPromise(makeSimFrameState),
      simPhysicsConfig: createHostPhysics(world.chunkStore, {
        stepHeight: PLAYER_STEP_HEIGHT_M,
        walkSpeed: WALK_SPEED_M_PER_S,
        jumpSpeed: 1,
        openBelowWorld: true,
      }).simPhysicsConfig,
    }, true)
    expect(restarted.toSorted()).toEqual(['bow', 'contact', 'suffocation', 'void'])
  })
})
