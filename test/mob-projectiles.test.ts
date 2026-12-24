import { assert, describe, it } from '@effect/vitest'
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
  EventSubscriberCapacitySchema,
  makeBrewingService,
  makeMapService,
  makeSimFrameState,
  makeTimeService,
  makeVehicleService,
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
  gameplayOwnerRegistrations,
  initialBehaviourOfKind,
  makeGameplayFrameStateForOwner,
  makeGeneratedWorld,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import { makeUiFrameState } from '@nerima-games/mx-ui'
import { RedstoneWorldRuntimeLayer } from '@nerima-games/mx-redstone'
import { Context, Effect, Layer, Schema } from 'effect'
import { makeHostGameplayCommit } from '../apps/web/entrypoints/host-gameplay-commit'
import { makeHostGameplayBlockStateWorld } from '../apps/web/gameplay-block-state-world'
import { makeHostServiceContext, registerHostModules, splitStages } from '../apps/web/host-modules'
import { makeMapSurface } from '../apps/web/map-surface'
import { mobProjectileRenderDescriptors } from '../apps/web/mob-projectiles'
import { makeOwnerBackedHost } from '../apps/web/owner-backed-services'
import { FIXED_TICK_SECS } from '../apps/web/tick/fixed-step-frame'
import { makeHostWorldWrite } from '../apps/web/world-write-port'

// Nothing but the arena floor exists, so only the floor can stop a shot.
const FLOOR_Y = 180
const PLAYER_Z = 2.5
const MAX_TICKS = 400

const clock = FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) })

const arenaChunkSource = (floor: number): ChunkSource => (coord) => Effect.sync(() => {
  const blocks = new Uint16Array(CHUNK_SIZE_XZ * CHUNK_SIZE_XZ * CHUNK_HEIGHT)
  if (Number(coord.cx) === 0 && (Number(coord.cz) === 0 || Number(coord.cz) === 1)) {
    for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
      for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) blocks[blockIndex(x, FLOOR_Y, z)] = floor
    }
  }
  return { coord, blocks, biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'plains' as const) }
})

const makeArena = (kind: string, distance: number, isCreativeMode = false) => Effect.gen(function* () {
  const stone = yield* Effect.fromOption(blockIdOf('stone'))
  const chunkStore = yield* makeChunkStore(arenaChunkSource(stone), ChunkCapacity(64))
  const chunkStores: ChunkStoreRegistryApi = { forDimension: () => chunkStore }
  for (let cx = -2; cx <= 2; cx += 1) {
    for (let cz = -2; cz <= 2; cz += 1) yield* chunkStore.load(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
  }
  const hostWorldWrite = yield* makeHostWorldWrite({
    world: yield* Schema.decodeEffect(WorldIdSchema)('mob-projectiles-test'),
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
  const { coordinator } = hostWorldWrite
  const owned = yield* makeOwnerBackedHost({
    coordinator,
    world: yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', spawnX: 8.5, spawnZ: PLAYER_Z }),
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
  // The commit services main.ts runs with.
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
      worldWrite: hostWorldWrite.port,
      inputContext: yield* Layer.build(InputServiceLayer()),
      redstoneContext: yield* Layer.build(RedstoneWorldRuntimeLayer),
    }),
    renderQuality: undefined,
    draw: NO_DRAW_TARGET,
    chunkSync: NO_CHUNK_SYNC,
    uiFrameState: yield* makeUiFrameState,
    simState: yield* makeSimFrameState,
    gameplayState: yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID }),
    gameplayCommit,
    gameplayBlockStateWorld: makeHostGameplayBlockStateWorld({ coordinator, chunkStores, dimensionIds }),
    isActiveDimension: () => true,
    poweredRails: new Set<string>(),
    leverKeyOf: (lever) => JSON.stringify([lever.dimension, lever.position.x, lever.position.y, lever.position.z]),
    getMountedVehicleId: () => undefined,
    setMountedVehicleId: () => undefined,
    getVehicleControls: () => ({ throttle: 0, steering: 0 }),
    multiplayer: undefined,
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
    drawn: mobProjectileRenderDescriptors(coordinator, 'overworld'),
  }
})

/** Ticks until the player is hurt, recording what was drawn on the way. */
const runUntilHurt = (arena: Effect.Success<ReturnType<typeof makeArena>>) => Effect.gen(function* () {
  const start = yield* arena.health
  const drawnKinds = new Set<string>()
  for (let tick = 0; tick < MAX_TICKS; tick += 1) {
    yield* arena.tick
    for (const { kind } of yield* arena.drawn) drawnKinds.add(kind)
    if ((yield* arena.health) < start) return { hurt: true, drawnKinds: [...drawnKinds] }
  }
  return { hurt: false, drawnKinds: [...drawnKinds] }
})

describe('mob projectiles through the host wiring', () => {
  it.effect.each([
    { mob: 'skeleton', drawn: 'arrow' },
    { mob: 'witch', drawn: 'potion_of_poison' },
    { mob: 'blaze', drawn: 'fire_charge' },
    { mob: 'ghast', drawn: 'fire_charge' },
    { mob: 'shulker', drawn: 'shulker_shell' },
  ])('a $mob at range shoots something that is drawn and hurts', ({ mob, drawn }) => Effect.gen(function* () {
    const arena = yield* makeArena(mob, 12)
    assert.deepStrictEqual(yield* runUntilHurt(arena), { hurt: true, drawnKinds: [drawn] })
  }))

  it.effect('leaves a creative player unharmed', () => Effect.gen(function* () {
    const arena = yield* makeArena('skeleton', 12, true)
    assert.isFalse((yield* runUntilHurt(arena)).hurt)
  }))

  // With the owner id missing, a landed fireball aborts the whole mob stage on every later tick.
  it.effect('keeps shooting after a ghast fireball has landed', () => Effect.gen(function* () {
    const arena = yield* makeArena('ghast', 12)
    assert.isTrue((yield* runUntilHurt(arena)).hurt)
    let inFlight = yield* arena.drawn
    for (let tick = 0; tick < MAX_TICKS && inFlight.length === 0; tick += 1) {
      yield* arena.tick
      inFlight = yield* arena.drawn
    }
    assert.isNotEmpty(inFlight)
  }))

  it.effect('retires an arrow whose shooter died while it was in flight', () => Effect.gen(function* () {
    const arena = yield* makeArena('skeleton', 12)
    let inFlight = yield* arena.drawn
    for (let tick = 0; tick < MAX_TICKS && inFlight.length === 0; tick += 1) {
      yield* arena.tick
      inFlight = yield* arena.drawn
    }
    assert.isNotEmpty(inFlight)
    yield* arena.owned.views.entities.despawn(arena.shooter.id)
    for (let tick = 0; tick < 100; tick += 1) yield* arena.tick
    assert.isEmpty(yield* arena.drawn)
  }))
})
