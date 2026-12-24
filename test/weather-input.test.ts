import {
  BlockAxis,
  ChunkAxis,
  ClockPort,
  DeltaTimeSecs,
  EntityHealthPoints,
  EntityKind,
  EpochMillis,
  MonotonicTimeSecs,
  NonNegativeTickCount,
  PositionAxis,
  blockIdOf,
  blockPosition,
  chunkCoord,
  fixedClock,
  position,
} from '@nerima-games/mc-kernel'
import { describe, expect, it } from '@effect/vitest'
import { makeTimeService } from '@nerima-games/mc-sim'
import { CHUNK_SIZE_XZ, CHUNK_VOLUME, type ChunkSource, type Dimension } from '@nerima-games/mc-worldgen'
import {
  drainWeatherGameplayEvents,
  gameplayStages,
  hostileMobSnapshot,
  isDroppedItemBehaviour,
  makeGameplayFrameState,
  makeGeneratedWorld,
  spawnDroppedItems,
  type MobBehaviour,
  type WeatherGameplayEvent,
} from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref } from 'effect'

import { temperatureAt } from '../apps/web/entrypoints/host-render'
import {
  LIGHTNING_INTERVAL_TICKS,
  LIGHTNING_PLAYER_ID,
  applyWeatherEvents,
  lightningDue,
  lightningSequenceAt,
  submitWeatherInput,
  type LightningStrike,
  type WeatherTickContext,
} from '../apps/web/tick/weather-input'

type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard'

const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))
const PLAYER_FEET = at(8.5, 64, 8.5)
const CLOCK = fixedClock({ monotonicSecs: MonotonicTimeSecs(10), wallClockEpochMillis: EpochMillis(10_000) })

const plains: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(id('air')),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => coord.cx === 0 ? 'snowy_plains' : 'plains'),
})

const makeHarness = Effect.gen(function* () {
  const world = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', chunkSource: plains, spawnX: 8.5, spawnZ: 8.5 })
  yield* world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0)))
  const time = yield* makeTimeService()
  const gameplayState = yield* makeGameplayFrameState
  const stage = Option.getOrThrow(Option.fromNullishOr(gameplayStages(
    gameplayState, world.chunkStore, world.entities, world.inventory, world.player, time,
  ).find(({ id: stageId }) => String(stageId) === 'gameplay:time-weather')))

  const conditions = {
    dead: false,
    difficulty: 'normal' as Difficulty,
    dimension: 'overworld' as Dimension,
    dimensionChanged: false,
    multiplayer: undefined as WeatherTickContext['h5a']['multiplayer'],
    weather: 'thunder' as 'clear' | 'rain' | 'thunder',
  }
  const playerDamage: number[] = []
  const strikes: LightningStrike[] = []
  const attributes = new Map<string, string>()
  let dirty = 0

  const context = {
    h5a: {
      canvas: { setAttribute: (name: string, value: string) => { attributes.set(name, value) } },
      currentChunkStore: world.chunkStore,
      entityManager: world.entities,
      gameplayState,
      isDroppedItemBehaviour,
      markSessionDirty: () => { dirty += 1 },
      get multiplayer() { return conditions.multiplayer },
      playerApi: {
        dimension: Effect.sync(() => conditions.dimension),
        pose: Effect.succeed({ feetPosition: PLAYER_FEET, yawRadians: 0, pitchRadians: 0 }),
      },
      survivalHunger: { snapshot: Effect.sync(() => ({ difficulty: conditions.difficulty })) },
      weather: { snapshot: Effect.sync(() => ({ weather: conditions.weather, remainingSecs: 300 })) },
    },
    applyPlayerDamage: ({ amount }: { amount: number }) => { playerDamage.push(amount) },
    time,
    showLightning: (strike: LightningStrike) => { strikes.push(strike) },
  } as unknown as WeatherTickContext

  /** One tick in the frame's order: submit, advance the clock, run the real weather stage, apply. */
  const tick = Effect.gen(function* () {
    yield* submitWeatherInput(context, conditions.dead)
    const { entities } = yield* Ref.get(gameplayState.weatherGameplayInput)
    yield* time.advance(NonNegativeTickCount(1))
    yield* Ref.update(gameplayState.tickCount, (count) => count + 1)
    yield* Ref.set(gameplayState.weather, { weather: conditions.weather, remainingSecs: 300 })
    yield* Effect.provideService(stage.run(DeltaTimeSecs(0.05)), ClockPort, CLOCK)
    yield* applyWeatherEvents(context, MonotonicTimeSecs(10), conditions.dimensionChanged)
    return entities
  })
  const ticks = (count: number) => Effect.forEach(Array.from({ length: count }), () => tick)
  const spawnZombie = (feetPosition: ReturnType<typeof at>, kind = 'zombie') => world.entities.spawn({
    kind: EntityKind(kind),
    feetPosition,
    healthPoints: EntityHealthPoints(20),
    behaviour: hostileMobSnapshot(undefined),
  })
  const healthOf = (entityId: string) => Effect.map(world.entities.snapshot, ({ entities }) =>
    entities.find((entity) => entity.id === entityId)?.healthPoints)

  return {
    attributes, conditions, context, dirtyCount: () => dirty, gameplayState, healthOf,
    playerDamage, spawnZombie, strikes, tick, ticks, time, world,
  }
})

/** Runs up to, and not including, the first tick on which lightning is due. */
const beforeStrike = Effect.tap(makeHarness, ({ ticks }) => ticks(LIGHTNING_INTERVAL_TICKS - 1))

describe('lightning timing', () => {
  it('is due on the tick whose clock reaches a multiple of the interval', () => {
    expect([478, 479, 480].map(lightningDue)).toEqual([false, true, false])
    expect(Array.from({ length: 960 }, (_, ticks) => ticks).filter(lightningDue)).toEqual([479, 959])
    expect([0, 479, 480, 960].map(lightningSequenceAt)).toEqual([0, 0, 1, 2])
  })
})

describe('weather input', () => {
  it.effect('strikes twice in 960 thunder ticks, numbered like the flash', () => Effect.gen(function* () {
    const { playerDamage, strikes, ticks, time } = yield* makeHarness
    const start = lightningSequenceAt((yield* time.snapshot).ticks)

    yield* ticks(960)

    expect(strikes).toEqual([
      { sequence: start + 1, at: PLAYER_FEET, expiresAtSecs: 10.35 },
      { sequence: start + 2, at: PLAYER_FEET, expiresAtSecs: 10.35 },
    ])
    expect(playerDamage).toEqual([5, 5])
  }))

  it.effect.each([
    ['multiplayer', { multiplayer: {} as WeatherTickContext['h5a']['multiplayer'] }],
    ['the Nether', { dimension: 'nether' as const }],
    ['rain', { weather: 'rain' as const }],
  ])('lists no entity in %s', ([, change]) => Effect.gen(function* () {
    const { conditions, strikes, tick } = yield* beforeStrike
    Object.assign(conditions, change)

    expect(yield* tick).toEqual([])
    expect(strikes).toEqual([])
  }))

  it.effect('replaces the entities of the strike on the next tick', () => Effect.gen(function* () {
    const { tick } = yield* beforeStrike

    expect((yield* tick).map(({ id: entityId }) => entityId)).toEqual([LIGHTNING_PLAYER_ID])
    expect(yield* tick).toEqual([])
  }))

  it.effect('leaves out a dead player, dropped items and lit TNT', () => Effect.gen(function* () {
    const { conditions, spawnZombie, strikes, tick, world } = yield* beforeStrike
    conditions.dead = true
    yield* spawnDroppedItems(world.entities, [{ item: 'stone', count: 1, at: PLAYER_FEET }])
    yield* spawnZombie(PLAYER_FEET, 'primed_tnt')

    expect(yield* tick).toEqual([])
    expect(strikes).toEqual([])
  }))

  it.effect('spares entities under a roof and in chunks that are not loaded', () => Effect.gen(function* () {
    const { conditions, spawnZombie, strikes, tick, world } = yield* beforeStrike
    conditions.dead = true
    yield* world.chunkStore.setBlock(blockPosition(BlockAxis(2), BlockAxis(70), BlockAxis(2)), id('stone'))
    const sheltered = yield* spawnZombie(at(2.5, 64, 2.5))
    const unloaded = yield* spawnZombie(at(1000.5, 64, 2.5))

    expect((yield* tick).map(({ id: entityId, exposedToSky }) => [entityId, exposedToSky])).toEqual([
      [sheltered.id, false],
      [unloaded.id, false],
    ])
    expect(strikes).toEqual([])
  }))

  it.effect.each([
    ['peaceful', []],
    ['easy', [3]],
    ['normal', [5]],
    ['hard', [7]],
  ] as const)('damages by the %s difficulty', ([difficulty, expected]) => Effect.gen(function* () {
    const { conditions, dirtyCount, playerDamage, strikes, tick } = yield* beforeStrike
    conditions.difficulty = difficulty

    yield* tick

    expect(strikes).toHaveLength(1)
    expect(playerDamage).toEqual(expected)
    expect(dirtyCount()).toBe(expected.length)
  }))

  it.effect('damages a mob beside the player and reports who was hit', () => Effect.gen(function* () {
    const { attributes, healthOf, playerDamage, spawnZombie, tick } = yield* beforeStrike
    const zombie = yield* spawnZombie(at(9.5, 64, 8.5))

    yield* tick

    expect(yield* healthOf(zombie.id)).toBe(15)
    expect(playerDamage).toEqual([5])
    expect(attributes.get('data-weather-damaged')?.split(' ').sort()).toEqual([zombie.id, LIGHTNING_PLAYER_ID].sort())
  }))

  it.effect('does not apply mob damage to the roster of a dimension entered during the tick', () => Effect.gen(function* () {
    const { attributes, conditions, healthOf, spawnZombie, tick } = yield* beforeStrike
    conditions.dead = true
    conditions.dimensionChanged = true
    const zombie = yield* spawnZombie(at(9.5, 64, 8.5))

    yield* tick

    expect(yield* healthOf(zombie.id)).toBe(20)
    expect(attributes.has('data-weather-damaged')).toBe(false)
  }))

  it.effect('drains the events it applied', () => Effect.gen(function* () {
    const { gameplayState, tick } = yield* beforeStrike

    yield* tick

    expect(yield* drainWeatherGameplayEvents(gameplayState)).toEqual<ReadonlyArray<WeatherGameplayEvent>>([])
  }))
})

describe('temperatureAt', () => {
  it.effect('reads the biome under the feet and stays temperate where no chunk is loaded', () => Effect.gen(function* () {
    const { world } = yield* makeHarness
    yield* world.chunkStore.load(chunkCoord(ChunkAxis(1), ChunkAxis(0)))

    expect(yield* temperatureAt(world.worldgenChunkStore, at(8.5, 64, 8.5))).toBe(0)
    expect(yield* temperatureAt(world.worldgenChunkStore, at(24.5, 64, 8.5))).toBe(0.8)
    expect(yield* temperatureAt(world.worldgenChunkStore, at(1000.5, 64, 8.5))).toBe(0.8)
  }))
})
