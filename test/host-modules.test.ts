import { mutableState } from '../apps/web/mutable-state'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { assert, describe, expect, it } from '@effect/vitest'
import { Context, Effect, Layer, Option, Ref, Result, Schema } from 'effect'
import {
  BlockAxis,
  itemStack,
  StackCount,
  blockIdOf,
  blockPosition,
  ChunkAxis,
  chunkCoord,
  DeltaTimeSecs,
  DimensionIdSchema,
  EpochMillis,
  FixedClockLayer,
  MonotonicTimeSecs,
  position,
  PositionAxis,
  StageId,
  WorldIdSchema,
  WorldWriteBatchSchema,
  WorldWritePort,
} from '@nerima-games/mc-kernel'
import { collectStages, composeGame, STANDARD_STAGE_SKELETON } from '@nerima-games/mc-compose'
import {
  CropService,
  CropSnapshotSchema,
  InventoryService,
  makeBrewingService,
  makeSimFrameState,
  makeTimeService,
  makeVehicleService,
  PlayerService,
  PlayerServiceSnapshotSchema,
  TimeService,
  VehicleService,
  WorldCommitCoordinator,
  type SimFrameState,
} from '@nerima-games/mc-sim'
import { EMPTY_SYNC_REPORT, InputService, InputServiceLayer, NO_CHUNK_SYNC, NO_DRAW_TARGET, type ChunkSyncPort } from '@nerima-games/mc-render'
import { RedstoneWorldRuntime, RedstoneWorldRuntimeLayer } from '@nerima-games/mx-redstone'
import { makeUiFrameState } from '@nerima-games/mx-ui'
import {
  ExperienceOrbVitalsOwnerSnapshotSchema,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STAGE_IDS,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayVillagerTradeSnapshotSchema,
  GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
  drainBlockStateRuleResults,
  makeGameplayFrameStateForOwner,
  makeGeneratedWorld,
  requestStatusEffect,
  snapshotStatusEffects,
  type GameplayBlockStateWorldApi,
  type GameplayOwnerInitialState,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import { disconnectedTransport, makeMultiplayerHost, TransportPort } from '@nerima-games/mx-multiplayer'
import {
  ChunkCapacity,
  ChunkStore,
  generatedChunkSource,
  makeChunkStore,
  NoiseSeed,
  type ChunkStoreRegistryApi,
} from '@nerima-games/mc-worldgen'
import {
  makeHostServiceContext,
  MobEntityManager,
  registerHostModules,
  splitStages,
  type HostGameModule,
  type HostModulesDeps,
  type HostServiceInstances,
  type GameplayCommitServices,
} from '../apps/web/host-modules'
import { makeOwnerBackedHost } from '../apps/web/owner-backed-services'
import { makeHostWorldWrite } from '../apps/web/world-write-port'
import { makeHostGameplayBlockStateWorld } from '../apps/web/gameplay-block-state-world'
import { createHostWorkstationSnapshots } from '../apps/web/entrypoints/host-workstations'
import { FIXED_TICK_SECS, makeFixedStepFrameLoop } from '../apps/web/tick/fixed-step-frame'
import { runHostFrame } from '../apps/web/tick/host-frame'

// The browser twin of this list is e2e/smoke.e2e.ts #3b; both must change together.
const SMOKE_STAGE_ORDER = [
  'sim:physics',
  'gameplay:vehicles',
  'gameplay:interactions',
  'gameplay:block-state-rules',
  'gameplay:fire',
  'gameplay:survival-hunger',
  'gameplay:entities',
  'gameplay:ender-dragon',
  'gameplay:fluids',
  'redstone:power',
  'redstone:effects',
  'gameplay:time-weather',
  'render:camera-mirror',
  'render:chunk-sync',
  'render:post-fx',
  'render:draw',
  'ui:hud-sync',
  'ui:overlay-sync',
  'gameplay:goal-progress',
]

// InputService and RedstoneWorldRuntime are built once into a Context, as
// platform-adapters.ts does, so the scope of the test owns them. The player and
// entity services are wired as main.ts wires them: the owner-backed adapters
// over one coordinator, with the generated world's services behind the views.
const makeHostWithInitial = (initial: GameplayOwnerInitialState) => Effect.gen(function* () {
  const chunkStore = yield* makeChunkStore(generatedChunkSource(NoiseSeed(1)), ChunkCapacity(16))
  const chunkStores: ChunkStoreRegistryApi = { forDimension: () => chunkStore }
  const hostWorldWrite = yield* makeHostWorldWrite({
    world: yield* Schema.decodeEffect(WorldIdSchema)('host-modules-test'),
    owners: yield* Effect.fromResult(gameplayOwnerRegistrations(initial)),
    chunkStores,
  })
  const generated = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 })
  const owned = yield* makeOwnerBackedHost({
    coordinator: hostWorldWrite.coordinator,
    world: generated,
    ownerIds: {
      player: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: GAMEPLAY_VITALS_OWNER_ID,
      entities: GAMEPLAY_ENTITIES_OWNER_ID,
    },
  })
  const instances: HostServiceInstances = {
    time: yield* makeTimeService(),
    player: owned.stagePlayer,
    vehicles: yield* makeVehicleService(),
    entities: owned.entityManager,
    chunkStore,
    worldWrite: hostWorldWrite.port,
    inputContext: yield* Layer.build(InputServiceLayer()),
    redstoneContext: yield* Layer.build(RedstoneWorldRuntimeLayer),
  }
  const gameplayCommit: GameplayCommitServices = {
    coordinator: hostWorldWrite.coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
    droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
    brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
    brewingService: yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID),
  }
  const gameplayBlockStateWorld = makeHostGameplayBlockStateWorld({
    coordinator: hostWorldWrite.coordinator,
    chunkStores,
    dimensionIds: yield* Effect.all({
      overworld: Schema.decodeEffect(DimensionIdSchema)('overworld'),
      nether: Schema.decodeEffect(DimensionIdSchema)('nether'),
      end: Schema.decodeEffect(DimensionIdSchema)('end'),
    }),
  })
  return {
    instances,
    owned,
    generated,
    hostWorldWrite,
    gameplayCommit,
    gameplayBlockStateWorld,
    coordinator: hostWorldWrite.coordinator,
  }
})

const makeHost = makeHostWithInitial({})

const makeInstances = Effect.map(makeHost, ({ instances }) => instances)

const makeDeps = (
  { instances, gameplayCommit, gameplayBlockStateWorld }: {
    readonly instances: HostServiceInstances
    readonly gameplayCommit: GameplayCommitServices
    readonly gameplayBlockStateWorld: GameplayBlockStateWorldApi
  },
  chunkSync: ChunkSyncPort = NO_CHUNK_SYNC,
  simState?: SimFrameState,
) =>
  Effect.gen(function* () {
    const deps: HostModulesDeps = {
      services: makeHostServiceContext(instances),
      renderQuality: undefined,
      draw: NO_DRAW_TARGET,
      chunkSync,
      uiFrameState: yield* makeUiFrameState,
      simState: simState ?? (yield* makeSimFrameState),
      gameplayState: yield* makeGameplayFrameStateForOwner({
        coordinator: gameplayCommit.coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      }),
      gameplayCommit,
      gameplayBlockStateWorld,
      markRedstoneDirty: () => {},
      isActiveDimension: () => true,
      poweredRails: new Set<string>(),
      leverKeyOf: (lever) =>
        JSON.stringify([lever.dimension, lever.position.x, lever.position.y, lever.position.z]),
      getMountedVehicleId: () => undefined,
      setMountedVehicleId: () => undefined,
      getVehicleControls: () => ({ throttle: 0, steering: 0 }),
      multiplayer: undefined,
      sendPortalUseCommand: () => false,
      isCreativeMode: false,
    }
    return deps
  })

const FEET = blockPosition(BlockAxis(1), BlockAxis(100), BlockAxis(2))

// Stands the player in one portal cell and steps the registered interactions
// stage, which owns the walk-in portal timer, at the host's fixed tick.
const standInPortal = (
  portal: 'end_portal' | 'nether_portal',
  sendPortalUseCommand: HostModulesDeps['sendPortalUseCommand'],
) =>
  Effect.gen(function* () {
    const host = yield* makeHost
    const { chunkStore, player } = host.instances
    yield* chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0)))
    const writeFeet = (block: 'end_portal' | 'nether_portal' | 'air') => Effect.gen(function* () {
      yield* host.hostWorldWrite.port.applyBatch(yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
        world: host.coordinator.worldId,
        expectedWorldRevision: yield* host.coordinator.revision,
        dimension: 'overworld',
        expectedDimensionRevision: yield* host.coordinator.dimensionRevision('overworld'),
        edits: [{ position: FEET, block: Option.getOrThrow(blockIdOf(block)) }],
      }))
    })
    yield* writeFeet(portal)
    yield* player.restore({
      ...(yield* player.pose),
      feetPosition: position(PositionAxis(1.5), PositionAxis(100), PositionAxis(2.5)),
    }, 'overworld')
    const deps: HostModulesDeps = {
      ...(yield* makeDeps(host)),
      multiplayer: { host: yield* makeMultiplayerHost.pipe(Effect.provideService(TransportPort, yield* disconnectedTransport)) },
      sendPortalUseCommand,
    }
    const interactions = (yield* registerHostModules(deps))
      .find((module) => module.name === '@nerima-games/mx-gameplay')
      ?.frameStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
    assert.isDefined(interactions)
    const stand = (secs: number) => Effect.provide(
      Effect.forEach(
        Array.from({ length: Math.round(secs / FIXED_TICK_SECS) }),
        () => interactions.run(DeltaTimeSecs(FIXED_TICK_SECS)),
        { discard: true },
      ),
      FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
    )
    return { stand, writeFeet, player, portalDwell: Ref.get(deps.gameplayState.portalDwell) }
  })

// Runs the registered survival-hunger stage once over the vitals owner the host
// reads, as main.ts wires it, with one jump's exhaustion already submitted.
const runRegisteredHungerStage = (mode: 'single-player survival' | 'creative' | 'multiplayer') =>
  Effect.gen(function* () {
    const host = yield* makeHost
    const { coordinator } = host
    const gameplayState = yield* makeGameplayFrameStateForOwner({
      coordinator,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    })
    const multiplayer = mode === 'multiplayer'
      ? { host: yield* makeMultiplayerHost.pipe(Effect.provideService(TransportPort, yield* disconnectedTransport)) }
      : undefined
    const modules = yield* registerHostModules({
      ...(yield* makeDeps(host)),
      gameplayState,
      multiplayer,
      isCreativeMode: mode === 'creative',
    })
    const hunger = modules
      .find((module) => module.name === '@nerima-games/mx-gameplay')
      ?.frameStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.survivalHunger)
    assert.isDefined(hunger)

    yield* gameplayState.survivalHunger.submit({ _tag: 'jump', count: 1, sprinting: false })
    const before = yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
    yield* Effect.provide(
      hunger.run(DeltaTimeSecs(0.5)),
      FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
    )
    const after = yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
    return { before, after }
  })

describe('host modules', () => {
  it.effect('reads live villager and brewing snapshots after owner updates', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const { coordinator, brewingService } = host.gameplayCommit
      if (brewingService === undefined) throw new Error('host brewing service is missing')
      const snapshots = createHostWorkstationSnapshots(coordinator, brewingService)
      const beforeTrades = yield* snapshots.trades
      const beforeBrewing = yield* snapshots.brewing
      expect(beforeBrewing.bottles[0]).toBeUndefined()

      const bottle = yield* Effect.fromResult(itemStack('water_bottle', StackCount(1)))
      yield* brewingService.setBottle(0, bottle).pipe(Effect.provideService(WorldCommitCoordinator, coordinator))
      yield* coordinator.commitFromSnapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
        (current) => Effect.succeed({
          expectedRevision: current.revision,
          expectedDimensions: [],
          changes: [{
            ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
            state: { ...current.state, restockElapsedSecs: current.state.restockElapsedSecs + 1 },
          }],
        }),
      )

      const afterTrades = yield* snapshots.trades
      const afterBrewing = yield* snapshots.brewing
      expect(afterTrades.restockElapsedSecs).toBe(beforeTrades.restockElapsedSecs + 1)
      expect(afterBrewing.bottles[0]?.item).toBe('water_bottle')
    }))


  it.effect('keeps crop state out of the Context and advances its owner once per frame', () =>
    Effect.gen(function* () {
      const crops = yield* Schema.decodeUnknownEffect(CropSnapshotSchema)({
        crops: [{ dimension: 'overworld', position: { x: 1, y: 65, z: 2 }, crop: 'potato_crop', growthSecs: 120 }],
      })
      const host = yield* makeHostWithInitial({ crops })
      const deps = yield* makeDeps(host)
      expect(Option.isNone(Context.getOption(deps.services, CropService))).toBe(true)
      const game = yield* composeGame(yield* registerHostModules(deps))

      for (let frame = 0; frame < 3; frame += 1) {
        yield* Effect.provide(
          game.runFrame(DeltaTimeSecs(0.05)),
          FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
        )
      }

      const saved = (yield* host.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state
      expect(saved.crops).toHaveLength(1)
      expect(saved.crops[0]?.growthSecs).toBeCloseTo(120.15)
    }))

  it.effect('projects a crop stage onto its block state through the wired block-state world', () =>
    Effect.gen(function* () {
      // 480 s to maturity over 7 ages: one 0.05 s frame crosses age 1 at 68.57 s.
      const cropPosition = { x: 1, y: 100, z: 2 }
      const crops = yield* Schema.decodeUnknownEffect(CropSnapshotSchema)({
        crops: [{ dimension: 'overworld', position: cropPosition, crop: 'potato_crop', growthSecs: 68.56 }],
      })
      const host = yield* makeHostWithInitial({ crops })
      const { chunkStore } = host.instances
      const potato = Option.getOrThrow(blockIdOf('potato_crop'))
      const at = blockPosition(BlockAxis(cropPosition.x), BlockAxis(cropPosition.y), BlockAxis(cropPosition.z))
      yield* chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0)))
      yield* host.hostWorldWrite.port.applyBatch(yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
        world: host.coordinator.worldId,
        expectedWorldRevision: yield* host.coordinator.revision,
        dimension: 'overworld',
        expectedDimensionRevision: yield* host.coordinator.dimensionRevision('overworld'),
        edits: [{ position: at, block: potato, state: { age: 0 } }],
      }))
      const deps = yield* makeDeps(host)
      const game = yield* composeGame(yield* registerHostModules(deps))

      yield* Effect.provide(
        game.runFrame(DeltaTimeSecs(0.05)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )

      expect(yield* chunkStore.getBlockWithState(at)).toMatchObject({ _tag: 'Block', block: potato, state: { age: 1 } })
      const saved = (yield* host.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state
      expect(saved.crops[0]?.growthSecs).toBeCloseTo(68.61)
      expect(yield* drainBlockStateRuleResults(deps.gameplayState)).toStrictEqual([{
        requestId: 'crop-growth:overworld:1:100:2:1',
        outcome: { _tag: 'Applied', edits: [{ position: at, block: potato, state: { age: 1 } }] },
      }])
    }))

  it.effect('commits gameplay stage changes and Context port batches through the same coordinator', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const { instances, hostWorldWrite, gameplayCommit } = host
      const coordinator = hostWorldWrite.coordinator
      const deps = yield* makeDeps(host)
      const modules = yield* registerHostModules(deps)
      const port = Context.get(deps.services, WorldWritePort)
      expect(port).toBe(hostWorldWrite.port)

      const interactions = modules.find((module) => module.name === '@nerima-games/mx-gameplay')
        ?.frameStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      assert.isDefined(interactions)
      yield* requestStatusEffect(deps.gameplayState, { type: 'speed', durationSecs: 30 })
      const before = yield* coordinator.revision
      yield* Effect.provide(
        interactions.run(DeltaTimeSecs(0.05)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )
      const afterStage = yield* coordinator.revision
      expect(afterStage).toBeGreaterThan(before)
      expect((yield* snapshotStatusEffects(deps.gameplayState, gameplayCommit)).effects)
        .toContainEqual({ type: 'speed', remainingSecs: 29.95, pulseClockSecs: 0, amplifier: 0 })

      yield* instances.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0)))
      const at = blockPosition(BlockAxis(1), BlockAxis(100), BlockAxis(1))
      const stone = Option.getOrThrow(blockIdOf('stone'))
      const batch = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
        world: coordinator.worldId,
        expectedWorldRevision: afterStage,
        dimension: 'overworld',
        expectedDimensionRevision: yield* coordinator.dimensionRevision('overworld'),
        edits: [{ position: at, block: stone }],
      })
      yield* port.applyBatch(batch)
      expect(yield* coordinator.revision).toBe(afterStage + 1)
      expect(yield* instances.chunkStore.getBlock(at)).toEqual({ _tag: 'Block', block: stone })
    }))

  it.effect('composes the stage order the browser smoke test asserts', () =>
    Effect.gen(function* () {
      const deps = yield* makeDeps(yield* makeHost)

      // Compile-time: providing `services` discharges every registration requirement.
      const registered: Effect.Effect<ReadonlyArray<HostGameModule>, never, never> = registerHostModules(deps)
      const modules = yield* registered
      const game = yield* composeGame(modules)

      expect(game.plan.order).toStrictEqual(SMOKE_STAGE_ORDER)
      expect(game.plan.order).not.toContain('render:input')
    }))

  it.effect('splits the composed order into tick stages and frame stages', () =>
    Effect.gen(function* () {
      const game = yield* composeGame(yield* registerHostModules(yield* makeDeps(yield* makeHost)))
      const split = yield* Effect.fromResult(
        splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON),
      )

      expect(split.tickStages.map((stage) => stage.id)).toStrictEqual([
        'sim:physics',
        'gameplay:vehicles',
        'gameplay:interactions',
        'gameplay:block-state-rules',
        'gameplay:fire',
        'gameplay:survival-hunger',
        'gameplay:entities',
        'gameplay:ender-dragon',
        'gameplay:fluids',
        'redstone:power',
        'redstone:effects',
        'gameplay:time-weather',
        'gameplay:goal-progress',
      ])
      expect(split.frameStages.map((stage) => stage.id)).toStrictEqual([
        'render:camera-mirror',
        'render:chunk-sync',
        'render:post-fx',
        'render:draw',
        'ui:hud-sync',
        'ui:overlay-sync',
      ])
      // Each id of the order lands in exactly one group.
      const ids = [...split.tickStages, ...split.frameStages].map((stage) => stage.id)
      expect([...ids].sort()).toStrictEqual([...game.plan.order].sort())
    }))

  it.effect('places multiplayer inbound and outbound with the tick stages', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const multiplayer = {
        host: yield* makeMultiplayerHost.pipe(Effect.provideService(TransportPort, yield* disconnectedTransport)),
      }
      const game = yield* composeGame(yield* registerHostModules({ ...(yield* makeDeps(host)), multiplayer }))
      const split = yield* Effect.fromResult(
        splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON),
      )
      const tickIds = split.tickStages.map((stage) => String(stage.id))

      expect(tickIds).toContain('multiplayer:inbound')
      expect(tickIds).toContain('multiplayer:outbound')
      expect(split.frameStages.map((stage) => String(stage.id)).filter((id) => id.startsWith('multiplayer:'))).toStrictEqual([])
    }))

  it.effect('a 60 Hz second of frames presents every frame and runs the tick stages 20 times', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const game = yield* composeGame(yield* registerHostModules(yield* makeDeps(host)))
      const split = yield* Effect.fromResult(
        splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON),
      )
      const runs = new Map<string, Array<number>>()
      const clock = FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) })
      const runStages = (stages: typeof split.tickStages, deltaSecs: DeltaTimeSecs) => Effect.provide(
        Effect.forEach(stages, (stage) => Effect.andThen(
          Effect.sync(() => { runs.set(String(stage.id), [...(runs.get(String(stage.id)) ?? []), deltaSecs]) }),
          stage.run(deltaSecs),
        ), { discard: true }),
        clock,
      )
      const input = Context.get(host.instances.inputContext, InputService)
      const reads: Array<unknown> = []
      const ended: Array<unknown> = []
      let looks = 0
      let previous: MonotonicTimeSecs | undefined
      const fixedStep = yield* makeFixedStepFrameLoop()
      const timeBefore = yield* host.instances.time.snapshot
      const frameAt = (nowSecs: number) => runHostFrame({
        input: {
          snapshot: () => {
            const reading = Effect.runSync(input.snapshot)
            reads.push(reading)
            return reading
          },
          endFrame: (frame) => Effect.andThen(Effect.sync(() => { ended.push(frame) }), input.endFrame(frame)),
        },
        fixedStep,
        nativeInputQueue: createHostInputState().nativeInputQueue,
        previousFrameSecs: mutableState(() => previous, (value) => { previous = value }),
        firstFrameSecs: 0.016,
        clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(0.001, raw), 0.05)),
        look: () => { looks += 1 },
        tick: () => Effect.as(runStages(split.tickStages, FIXED_TICK_SECS), 'continue' as const),
        presents: () => true,
        present: ({ timing }) => runStages(split.frameStages, timing.deltaSecs),
      }, MonotonicTimeSecs(nowSecs))

      // The first frame starts the clock; 60 more cover one second at 60 Hz.
      // Each is 0.3 ms past the 60 Hz instant, so no frame lands exactly on a
      // tick boundary, where mc-sim's delta truncation decides the tick.
      yield* frameAt(100)
      for (let frame = 1; frame <= 60; frame += 1) yield* frameAt(100 + (frame * 1000 / 60 + 0.3) / 1000)

      expect(runs.get('render:draw')).toHaveLength(61)
      expect(runs.get('ui:overlay-sync')).toHaveLength(61)
      expect(runs.get('sim:physics')).toHaveLength(20)
      expect(runs.get('gameplay:block-state-rules')).toHaveLength(20)
      expect(new Set(runs.get('sim:physics'))).toStrictEqual(new Set([FIXED_TICK_SECS]))
      expect(runs.get('render:draw')?.slice(2).every((delta) => Math.abs(delta - 1 / 60) < 1e-9)).toBe(true)
      expect((yield* host.instances.time.snapshot).ticks).toBe(timeBefore.ticks + 20)
      expect(looks).toBe(61)
      expect(ended).toHaveLength(61)
      ended.forEach((frame, index) => { expect(frame).toBe(reads[index]) })
    }))

  it.effect('resolves every host service tag to the instance the host passed in', () =>
    Effect.gen(function* () {
      const instances = yield* makeInstances
      const services = makeHostServiceContext(instances)

      expect(Context.get(services, TimeService)).toBe(instances.time)
      expect(Context.get(services, PlayerService)).toBe(instances.player)
      expect(Option.isNone(Context.getOption(services, CropService))).toBe(true)
      expect(Context.get(services, VehicleService)).toBe(instances.vehicles)
      expect(Context.get(services, MobEntityManager)).toBe(instances.entities)
      expect(Context.get(services, ChunkStore)).toBe(instances.chunkStore)
      expect(Context.get(services, WorldWritePort)).toBe(instances.worldWrite)
      expect(Context.get(services, InputService)).toBe(Context.get(instances.inputContext, InputService))
      expect(Context.get(services, RedstoneWorldRuntime)).toBe(
        Context.get(instances.redstoneContext, RedstoneWorldRuntime),
      )
    }))

  it.effect('the registered sim:physics stage advances the host-owned TimeService', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const { instances } = host
      const modules = yield* registerHostModules(yield* makeDeps(host))
      const physics = modules
        .find((module) => module.name === '@nerima-games/mc-sim')
        ?.frameStages.find((stage) => stage.id === 'sim:physics')
      assert.isDefined(physics)

      const before = yield* instances.time.snapshot
      yield* Effect.provide(
        physics.run(DeltaTimeSecs(0.05)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )
      const after = yield* instances.time.snapshot

      expect(after.ticks).toBe(before.ticks + 1)
      expect(after.dayLengthTicks).toBe(before.dayLengthTicks)
    }))

  it.effect('mc-render registers the only chunk-sync stage and it updates the host ChunkSyncPort', () =>
    Effect.gen(function* () {
      let updates = 0
      const chunkSync: ChunkSyncPort = {
        update: Effect.sync(() => {
          updates += 1
          return EMPTY_SYNC_REPORT
        }),
      }
      const modules = yield* registerHostModules(yield* makeDeps(yield* makeHost, chunkSync))
      const chunkSyncStages = modules.flatMap((module) =>
        module.frameStages
          .filter((stage) => stage.id.endsWith(':chunk-sync'))
          .map((stage) => ({ module: module.name, stage })),
      )
      expect(chunkSyncStages.map(({ module, stage }) => `${module}/${stage.id}`)).toEqual([
        '@nerima-games/mc-render/render:chunk-sync',
      ])
      const [registered] = chunkSyncStages
      assert.isDefined(registered)

      yield* Effect.provide(
        registered.stage.run(DeltaTimeSecs(0.05)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )

      expect(updates).toBe(1)
    }))

  it.effect('gives the Context the owner-backed adapters and none of the generated world services', () =>
    Effect.gen(function* () {
      const { instances, owned, generated } = yield* makeHost
      const services = makeHostServiceContext(instances)

      expect(Context.get(services, PlayerService)).toBe(owned.stagePlayer)
      expect(Context.get(services, MobEntityManager)).toBe(owned.entityManager)
      // No registered module reads an InventoryService, so none is provided.
      expect(Option.isNone(Context.getOption(services, InventoryService))).toBe(true)
      const provided = [...services.mapUnsafe.values()]
      for (const raw of [generated.player, generated.inventory, generated.vitals, generated.entities]) {
        expect(provided).not.toContain(raw)
      }
    }))

  it.effect('a Context PlayerService write commits to the coordinator the host views read', () =>
    Effect.gen(function* () {
      const { instances, owned, coordinator } = yield* makeHost
      const player = Context.get(makeHostServiceContext(instances), PlayerService)
      const destination = position(PositionAxis(4.5), PositionAxis(80), PositionAxis(-6.5))

      yield* player.moveTo(destination)

      const committed = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(committed.state.pose.feetPosition).toEqual({ dimension: 'overworld', x: 4.5, y: 80, z: -6.5 })
      expect((yield* owned.views.player.pose).feetPosition).toEqual(destination)
    }))

  it.effect('the registered sim:physics stage writes the player through the same owner-backed adapter', () =>
    Effect.gen(function* () {
      const host = yield* makeHost
      const { owned, coordinator } = host
      const simState = yield* makeSimFrameState
      const modules = yield* registerHostModules(yield* makeDeps(host, NO_CHUNK_SYNC, simState))
      const physics = modules
        .find((module) => module.name === '@nerima-games/mc-sim')
        ?.frameStages.find((stage) => stage.id === 'sim:physics')
      assert.isDefined(physics)
      const destination = position(PositionAxis(-2.5), PositionAxis(90), PositionAxis(3.5))
      // A resolved position is applied with the stage's one `player.moveTo`.
      yield* Ref.set(simState.resolvedFeetPosition, Option.some(destination))

      yield* Effect.provide(
        physics.run(DeltaTimeSecs(0.05)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )

      const committed = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(committed.state.pose.feetPosition).toEqual({ dimension: 'overworld', x: -2.5, y: 90, z: 3.5 })
      expect((yield* owned.views.player.pose).feetPosition).toEqual(destination)
    }))
})

describe('walking into a portal in multiplayer', () => {
  it.effect.each(['end_portal', 'nether_portal'] as const)('asks the server to use the %s and stays until it answers', (portal) =>
    Effect.gen(function* () {
      const sent: Array<Parameters<HostModulesDeps['sendPortalUseCommand']>> = []
      const { stand, player, portalDwell } = yield* standInPortal(portal, (...command) => {
        sent.push(command)
        return true
      })

      yield* stand(3.5)
      expect(sent).toStrictEqual([])
      expect(yield* portalDwell).toMatchObject({ _tag: 'Standing', dwelledSecs: expect.closeTo(3.5) })

      yield* stand(1)
      expect(yield* player.dimension).toBe('overworld')
      expect((yield* player.pose).feetPosition).toMatchObject({ x: 1.5, y: 100, z: 2.5 })
      expect(sent).toStrictEqual([[FEET, portal === 'end_portal' ? 'EndPortalUseCommand' : 'NetherPortalUseCommand']])

      yield* stand(3)
      expect(sent).toHaveLength(1)
      yield* stand(5)
      expect(sent).toHaveLength(2)
      expect(yield* player.dimension).toBe('overworld')
    }))

  it.effect('asks again on the next tick while the command cannot be sent', () =>
    Effect.gen(function* () {
      let connected = false
      let attempts = 0
      const { stand, player, portalDwell } = yield* standInPortal('end_portal', () => {
        attempts += 1
        return connected
      })

      yield* stand(5)
      expect(attempts).toBeGreaterThan(1)
      expect(yield* player.dimension).toBe('overworld')
      expect(yield* portalDwell).toStrictEqual({ _tag: 'Standing', dwelledSecs: 4 })

      connected = true
      yield* stand(FIXED_TICK_SECS)
      expect(yield* portalDwell).toMatchObject({ _tag: 'Cooling' })
      expect(yield* player.dimension).toBe('overworld')
    }))

  it.effect('forgets the wait when the player is no longer in the portal', () =>
    Effect.gen(function* () {
      let attempts = 0
      const { stand, writeFeet, portalDwell } = yield* standInPortal('nether_portal', () => {
        attempts += 1
        return true
      })

      yield* stand(3)
      yield* writeFeet('air')
      yield* stand(FIXED_TICK_SECS)
      expect(yield* portalDwell).toStrictEqual({ _tag: 'Outside' })
      yield* writeFeet('nether_portal')
      yield* stand(3)
      expect(attempts).toBe(0)
    }))

  it.effect('does not ask to go back while the player stays in a portal on the other side', () =>
    Effect.gen(function* () {
      let attempts = 0
      const { stand, writeFeet, player } = yield* standInPortal('nether_portal', () => {
        attempts += 1
        return true
      })

      yield* stand(4.5)
      expect(attempts).toBe(1)
      yield* player.restore(yield* player.pose, 'nether')
      yield* stand(30)
      expect(attempts).toBe(1)

      yield* writeFeet('air')
      yield* stand(FIXED_TICK_SECS)
      yield* writeFeet('nether_portal')
      yield* stand(7.5)
      expect(attempts).toBe(1)
      yield* stand(1)
      expect(attempts).toBe(2)
    }))

  it.effect('does not count terrain that is still loading as stepping out of the portal', () =>
    Effect.gen(function* () {
      let attempts = 0
      const { stand, player } = yield* standInPortal('nether_portal', () => {
        attempts += 1
        return true
      })
      const inPortal = yield* player.pose

      yield* stand(4.5)
      yield* player.restore({
        ...inPortal,
        feetPosition: position(PositionAxis(1000.5), PositionAxis(100), PositionAxis(1000.5)),
      }, 'nether')
      yield* stand(5)
      yield* player.restore(inPortal, 'nether')
      yield* stand(30)
      expect(attempts).toBe(1)
    }))
})

describe('splitStages', () => {
  const stage = (id: string, after?: ReadonlyArray<string>) => ({
    id: StageId(id),
    ...(after === undefined ? {} : { after: after.map(StageId) }),
    run: () => Effect.void,
  })

  const failureOf = <A, E>(result: Result.Result<A, E>): E | undefined =>
    Result.isFailure(result) ? result.failure : undefined

  it('keeps the order within each group', () => {
    const stages = [stage('render:draw'), stage('sim:physics'), stage('mod:custom', ['sim:physics'])]
    const split = Result.getOrThrow(
      splitStages(stages, ['sim:physics', 'mod:custom', 'render:draw'].map(StageId), STANDARD_STAGE_SKELETON),
    )
    expect(split.tickStages.map(({ id }) => id)).toStrictEqual(['sim:physics', 'mod:custom'])
    expect(split.frameStages.map(({ id }) => id)).toStrictEqual(['render:draw'])
  })

  it('fails for a stage left in the input phase', () => {
    expect(failureOf(splitStages([stage('render:input')], [StageId('render:input')], STANDARD_STAGE_SKELETON)))
      .toStrictEqual({ _tag: 'StageInInputPhase', stage: 'render:input' })
  })

  it('fails for a tick stage ordered after a frame stage', () => {
    const stages = [stage('render:draw'), stage('mod:after-draw', ['render:draw'])]
    expect(failureOf(splitStages(stages, ['render:draw', 'mod:after-draw'].map(StageId), STANDARD_STAGE_SKELETON)))
      .toStrictEqual({ _tag: 'TickStageAfterFrameStage', stage: 'mod:after-draw', after: 'render:draw' })
  })

  it('fails for an ordered id registered zero times or twice', () => {
    expect(failureOf(splitStages([], [StageId('sim:physics')], STANDARD_STAGE_SKELETON)))
      .toStrictEqual({ _tag: 'StageNotRegisteredOnce', stage: 'sim:physics', registrations: 0 })
    expect(failureOf(
      splitStages([stage('sim:physics'), stage('sim:physics')], [StageId('sim:physics')], STANDARD_STAGE_SKELETON),
    )).toStrictEqual({ _tag: 'StageNotRegisteredOnce', stage: 'sim:physics', registrations: 2 })
  })

  it('fails for a skeleton without the network outbound boundary', () => {
    expect(failureOf(splitStages([], [], STANDARD_STAGE_SKELETON.filter((phase) => phase.name !== 'network:outbound'))))
      .toStrictEqual({ _tag: 'SkeletonWithoutNetworkOutbound' })
  })
})

describe('the registered survival-hunger stage', () => {
  it.effect('advances the vitals owner in single-player survival', () =>
    Effect.gen(function* () {
      const { before, after } = yield* runRegisteredHungerStage('single-player survival')

      expect(after.revision).not.toBe(before.revision)
      expect(after.state.vitals.foodTimerSecs).toBeGreaterThan(before.state.vitals.foodTimerSecs)
      expect(after.state.vitals.exhaustion).toBeGreaterThan(before.state.vitals.exhaustion)
    }))

  // The server's vitals overwrite health, hunger and experience but not the
  // food timer or exhaustion, so a local tick would drift them.
  it.effect('leaves the vitals owner untouched in multiplayer', () =>
    Effect.gen(function* () {
      const { before, after } = yield* runRegisteredHungerStage('multiplayer')

      expect(after).toStrictEqual(before)
    }))

  it.effect('leaves the vitals owner untouched in creative', () =>
    Effect.gen(function* () {
      const { before, after } = yield* runRegisteredHungerStage('creative')

      expect(after).toStrictEqual(before)
    }))

  it.effect.each([
    ['survival', 'end', 17, 1.5],
    ['creative', 'end', 20, 1.5],
    ['creative', 'overworld', 20, 1],
  ] as const)('runs the dragon in %s in the %s and leaves the player at %d health', ([mode, dimension, health, phaseTimerSecs]) =>
    Effect.gen(function* () {
      const at = { x: 4, y: 68, z: 0 }
      const host = yield* makeHostWithInitial({
        playerPose: {
          feetPosition: position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)),
          yawRadians: 0,
          pitchRadians: 0,
        },
        dimension,
      })
      const deps = yield* makeDeps(host)
      const encounter = deps.gameplayState.enderDragonEncounter
      yield* encounter.restore({ phase: 'perching', phaseTimerSecs: 1, health: 200, rewardEmitted: false })
      yield* encounter.setDragonPosition({ dimension: 'end', ...at })
      const modules = yield* registerHostModules({
        ...deps,
        isActiveDimension: (active) => active === dimension,
        isCreativeMode: mode === 'creative',
      })
      const dragon = modules
        .find((module) => module.name === '@nerima-games/mx-gameplay')
        ?.frameStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.enderDragon)
      assert.isDefined(dragon)

      yield* Effect.provide(
        dragon.run(DeltaTimeSecs(0.5)),
        FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
      )

      const { state } = yield* host.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
      expect(state.vitals.healthPoints).toBe(health)
      expect((yield* encounter.snapshot).phaseTimerSecs).toBe(phaseTimerSecs)
    }))
})
