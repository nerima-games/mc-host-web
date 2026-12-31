import {
  blockIdOf,
  ChunkAxis,
  chunkCoord,
  DimensionIdSchema,
  EntityHealthPoints,
  EntityKind,
  EpochMillis,
  FixedClockLayer,
  MonotonicTimeSecs,
  position,
  PositionAxis,
  WorldIdSchema,
} from '@nerima-games/mc-kernel'
import { collectStages, composeGame, STANDARD_STAGE_SKELETON } from '@nerima-games/mc-compose'
import { InputServiceLayer, NO_CHUNK_SYNC, NO_DRAW_TARGET } from '@nerima-games/mc-render'
import {
  DomainEventBus,
  DomainEventBusLayer,
  type Entity,
  EventSubscriberCapacitySchema,
  makeBrewingService,
  makeMapService,
  makeSimFrameState,
  makeTimeService,
  makeVehicleService,
  type InventoryServiceApi,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, ChunkCapacity, makeChunkStore, type ChunkSource, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import {
  ExperienceOrbVitalsOwnerSnapshotSchema,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_MAPS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  type GameplayFrameState,
  gameplayOwnerRegistrations,
  initialBehaviourOfKind,
  makeGameplayFrameStateForOwner,
  makeGeneratedWorld,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import { makeUiFrameState } from '@nerima-games/mx-ui'
import { RedstoneWorldRuntimeLayer } from '@nerima-games/mx-redstone'
import { Context, Effect, Layer, Schema, type Scope } from 'effect'
import { makeHostGameplayCommit } from '../../apps/web/entrypoints/host-gameplay-commit'
import { makeHostGameplayBlockStateWorld } from '../../apps/web/gameplay-block-state-world'
import { makeHostServiceContext, registerHostModules, splitStages } from '../../apps/web/host-modules'
import { makeMapSurface } from '../../apps/web/map-surface'
import { makeOwnerBackedHost, type OwnerBackedHost } from '../../apps/web/owner-backed-services'
import { FIXED_TICK_SECS } from '../../apps/web/tick/fixed-step-frame'
import { makeHostWorldWrite, makeWorldWritePortFromCoordinator } from '../../apps/web/world-write-port'

// Nothing but the arena floor exists, so only the floor can stop a shot.
export const FLOOR_Y = 180
export const PLAYER_Z = 2.5

const clock = FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) })

const arenaChunkSource = (floor: number): ChunkSource => (coord) => Effect.sync(() => {
  const blocks = new Uint16Array(CHUNK_SIZE_XZ * CHUNK_SIZE_XZ * CHUNK_HEIGHT)
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) blocks[blockIndex(x, FLOOR_Y, z)] = floor
  }
  return { coord, blocks, biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'plains' as const) }
})

export type GameplayArena = Readonly<{
  shooter: Entity<MobBehaviour>
  owned: OwnerBackedHost
  tick: Effect.Effect<void>
  health: Effect.Effect<number, unknown>
  coordinator: WorldCommitCoordinatorApi
  gameplayState: GameplayFrameState
  chunkStore: Effect.Success<ReturnType<typeof makeChunkStore>>
}>

/** One mob and the player on a bare floor, ticked by the stages and commit services main.ts runs with. */
export const makeArena = (
  kind: string,
  distance: number,
  isCreativeMode = false,
  wrapCoordinator?: (coordinator: WorldCommitCoordinatorApi, inventory: InventoryServiceApi) => WorldCommitCoordinatorApi,
): Effect.Effect<GameplayArena, unknown, Scope.Scope> => Effect.gen(function* () {
  const stone = yield* Effect.fromOption(blockIdOf('stone'))
  const chunkStore = yield* makeChunkStore(arenaChunkSource(stone), ChunkCapacity(64))
  const chunkStores: ChunkStoreRegistryApi = { forDimension: () => chunkStore }
  for (const cz of [0, 1]) yield* chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz)))
  const hostWorldWrite = yield* makeHostWorldWrite({
    world: yield* Schema.decodeEffect(WorldIdSchema)('gameplay-arena'),
    owners: yield* Effect.fromResult(gameplayOwnerRegistrations({
      dimension: 'overworld',
      playerPose: {
        feetPosition: position(PositionAxis(8.5), PositionAxis(FLOOR_Y + 1), PositionAxis(PLAYER_Z)),
        yawRadians: 0,
        pitchRadians: 0,
      },
    })),
    chunkStores,
  })
  const generated = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 8.5, spawnZ: PLAYER_Z })
  const coordinator = wrapCoordinator?.(hostWorldWrite.coordinator, generated.inventory) ?? hostWorldWrite.coordinator
  const owned = yield* makeOwnerBackedHost({
    coordinator,
    world: generated,
    ownerIds: {
      player: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: GAMEPLAY_VITALS_OWNER_ID,
      entities: GAMEPLAY_ENTITIES_OWNER_ID,
    },
  })
  const eventContext = yield* Layer.build(DomainEventBusLayer(Schema.decodeUnknownSync(EventSubscriberCapacitySchema)(256)))
  const dimensionIds = yield* Effect.all({
    overworld: Schema.decodeEffect(DimensionIdSchema)('overworld'),
    nether: Schema.decodeEffect(DimensionIdSchema)('nether'),
    end: Schema.decodeEffect(DimensionIdSchema)('end'),
  })
  const gameplayState = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
  const gameplayCommit = yield* makeHostGameplayCommit({
    coordinator,
    brewingService: yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID),
    mapService: yield* makeMapService(GAMEPLAY_MAPS_OWNER_ID, makeMapSurface(chunkStores), () => 0),
    eventBus: Context.get(eventContext, DomainEventBus),
  })
  const modules = yield* registerHostModules({
    services: makeHostServiceContext({
      time: yield* makeTimeService(),
      player: owned.stagePlayer,
      vehicles: yield* makeVehicleService(),
      entities: owned.entityManager,
      chunkStore,
      worldWrite: makeWorldWritePortFromCoordinator(coordinator),
      inputContext: yield* Layer.build(InputServiceLayer()),
      redstoneContext: yield* Layer.build(RedstoneWorldRuntimeLayer),
    }),
    renderQuality: undefined,
    draw: NO_DRAW_TARGET,
    chunkSync: NO_CHUNK_SYNC,
    uiFrameState: yield* makeUiFrameState,
    simState: yield* makeSimFrameState,
    gameplayState,
    gameplayCommit,
    markRedstoneDirty: () => {},
    gameplayBlockStateWorld: makeHostGameplayBlockStateWorld({ coordinator, chunkStores, dimensionIds }),
    isActiveDimension: () => true,
    poweredRails: new Set<string>(),
    leverKeyOf: (lever) => JSON.stringify([lever.dimension, lever.position.x, lever.position.y, lever.position.z]),
    getMountedVehicleId: () => undefined,
    setMountedVehicleId: () => undefined,
    getVehicleControls: () => ({ throttle: 0, steering: 0 }),
    multiplayer: undefined,
    sendPortalUseCommand: () => false,
    isCreativeMode,
  })
  const game = yield* composeGame(modules)
  const split = yield* Effect.fromResult(splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON))
  const shooter = yield* owned.views.entities.spawn({
    kind: EntityKind(kind),
    feetPosition: position(PositionAxis(8.5), PositionAxis(FLOOR_Y + 1), PositionAxis(PLAYER_Z + distance)),
    healthPoints: EntityHealthPoints(20),
    behaviour: initialBehaviourOfKind(EntityKind(kind)),
  })
  return {
    shooter,
    owned,
    tick: Effect.provide(Effect.forEach(split.tickStages, (stage) => stage.run(FIXED_TICK_SECS), { discard: true }), clock),
    health: Effect.map(
      coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
      ({ state }) => state.vitals.healthPoints,
    ),
    coordinator,
    gameplayState,
    chunkStore,
  }
})
