import {
  ChunkAxis,
  PositionAxis,
  blockIdOf,
  chunkCoord,
  position,
} from '@nerima-games/mc-kernel'
import { describe, expect, it } from '@effect/vitest'
import { CHUNK_SIZE_XZ, CHUNK_VOLUME, blockIndex, type ChunkSource, type Dimension } from '@nerima-games/mc-worldgen'
import { EYE_LEVEL_OFFSET, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'

import type { AudioRuntime } from '../apps/web/audio-runtime'
import { createMutableState } from '../apps/web/mutable-state'
import { caveAmbienceInterval, runCaveAmbience } from '../apps/web/tick/cave-ambience'
import { FIXED_TICK_SECS } from '../apps/web/tick/fixed-step-frame'

const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

const GROUND = at(8.5, 64, 8.5)
const DARK_ROOM = at(4.5, 20, 4.5)
const TORCHLIT_ROOM = at(12.5, 20, 12.5)

/** Stone up to the ground, with two closed 3 x 3 x 3 rooms in it, one of them lit by a torch. */
const caves: ChunkSource = (coord) => Effect.sync(() => {
  const blocks = new Uint16Array(CHUNK_VOLUME).fill(id('air'))
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
      for (let y = 0; y < 64; y += 1) blocks[blockIndex(x, y, z)] = id('stone')
    }
  }
  for (const centre of [4, 12]) {
    for (let x = centre - 1; x <= centre + 1; x += 1) {
      for (let z = centre - 1; z <= centre + 1; z += 1) {
        for (let y = 20; y < 23; y += 1) blocks[blockIndex(x, y, z)] = id('air')
      }
    }
  }
  blocks[blockIndex(11, 20, 11)] = id('torch')
  return { coord, blocks, biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'plains' as const) }
})

const makeHarness = Effect.gen(function* () {
  const world = yield* makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', chunkSource: caves, spawnX: 8.5, spawnZ: 8.5 })
  yield* world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0)))
  const played: string[] = []
  const sources: Array<Readonly<{ x: number; y: number; z: number }> | undefined> = []
  const play: AudioRuntime['play'] = (cueId, options) => {
    played.push(cueId)
    sources.push(options?.position)
  }
  const conditions = { dead: false, dimension: 'overworld' as Dimension, feet: DARK_ROOM }
  const context = {
    h5a: {
      currentChunkStore: world.chunkStore,
      playerApi: {
        ...world.player,
        dimension: Effect.sync(() => conditions.dimension),
        pose: Effect.sync(() => ({ feetPosition: conditions.feet, yawRadians: 0, pitchRadians: 0 })),
      },
    },
    audio: { play },
    random: () => 1,
    remainingSecs: createMutableState(caveAmbienceInterval(() => 1)),
  }
  const spend = (secs: number) => Effect.repeat(
    Effect.suspend(() => runCaveAmbience(context, conditions.dead)),
    { times: Math.round(secs / FIXED_TICK_SECS) - 1 },
  )
  return { conditions, context, played, sources, spend }
})

describe('cave ambience', () => {
  it.effect('sounds within five minutes in a dark cave, and again after the next interval', () => Effect.gen(function* () {
    const { played, spend } = yield* makeHarness
    yield* spend(299)
    expect(played).toEqual([])
    yield* spend(2)
    expect(played).toEqual(['caveAmbient'])
    yield* spend(301)
    expect(played).toEqual(['caveAmbient', 'caveAmbient'])
  }))

  it.effect.each([
    ['on the ground', { feet: GROUND }],
    ['in a torchlit cave', { feet: TORCHLIT_ROOM }],
    ['outside the loaded chunks', { feet: at(200.5, 20, 200.5) }],
    ['in another dimension', { dimension: 'nether' }],
    ['while dead', { dead: true }],
  ] as const)('stays silent %s', ([, change]) => Effect.gen(function* () {
    const { conditions, played, spend } = yield* makeHarness
    Object.assign(conditions, change)
    yield* spend(700)
    expect(played).toEqual([])
  }))

  it.effect.each([
    [{ sky: 0, block: 7 }, ['caveAmbient']],
    [{ sky: 0, block: 8 }, []],
    [{ sky: 1, block: 0 }, []],
  ] as const)('with light %o plays %o', ([light, expected]) => Effect.gen(function* () {
    const { context, played, spend } = yield* makeHarness
    context.h5a.currentChunkStore = {
      ...context.h5a.currentChunkStore,
      getLight: () => Effect.succeed({ _tag: 'Light', ...light }),
    }
    yield* spend(301)
    expect(played).toEqual(expected)
  }))

  it.effect('keeps the time already spent in the dark across a trip to the surface', () => Effect.gen(function* () {
    const { conditions, played, spend } = yield* makeHarness
    yield* spend(200)
    conditions.feet = GROUND
    yield* spend(200)
    conditions.feet = DARK_ROOM
    yield* spend(99)
    expect(played).toEqual([])
    yield* spend(2)
    expect(played).toEqual(['caveAmbient'])
  }))

  it.effect.each([
    { roll: 0, offset: -8 },
    { roll: 0.5, offset: 0 },
    { roll: 1, offset: 8 },
  ])('sounds from a place $offset blocks from the eye on each axis when chance gives $roll', ({ roll, offset }) => Effect.gen(function* () {
    const { context, sources, spend } = yield* makeHarness
    context.random = () => roll
    yield* spend(301)
    expect(sources).toEqual([
      { x: DARK_ROOM.x + offset, y: DARK_ROOM.y + EYE_LEVEL_OFFSET + offset, z: DARK_ROOM.z + offset },
    ])
  }))

  it('waits between two and five minutes', () => {
    expect([caveAmbienceInterval(() => 0), caveAmbienceInterval(() => 1)]).toEqual([120, 300])
  })
})
