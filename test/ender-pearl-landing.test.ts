import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord, type BlockType } from '@nerima-games/mc-kernel'
import { ENDER_PEARL_MAX_DISTANCE, enderPearlDisplacement, makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { enderPearlFlight } from '../apps/web/ender-pearl-landing'
import { suffocationAt } from './helpers/suffocation'

type Point = Readonly<{ x: number; y: number; z: number }>

// The scenes stand in the open air far above the terrain.
const FEET = { x: 8.5, y: 200, z: 14.5 }
const NORTH = { x: 0, y: 0, z: -1 }

const throwPearl = async (
  direction: Point,
  options: Readonly<{ from?: Point; blocks?: ReadonlyArray<readonly [number, number, number]>; type?: BlockType; chunks?: ReadonlyArray<number> }>,
) => {
  const { chunkStore } = await Effect.runPromise(makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
  for (const cz of options.chunks ?? [0]) {
    await Effect.runPromise(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
  }
  for (const [x, y, z] of options.blocks ?? []) {
    await Effect.runPromise(chunkStore.setBlock(
      blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
      Option.getOrThrow(blockIdOf(options.type ?? 'stone')),
    ))
  }
  const from = options.from ?? FEET
  const flight = Effect.runSync(enderPearlFlight(chunkStore, from, direction))
  const moved = enderPearlDisplacement(flight.direction.x, flight.direction.y, flight.direction.z, flight.distance)
  if (moved === undefined) throw new Error('mx-gameplay refused the throw')
  const landed = { x: from.x + moved.x, y: from.y + moved.y, z: from.z + moved.z }
  return { landed, suffocation: suffocationAt(chunkStore, landed) }
}

const layer = (y: number, fromZ: number, toZ: number): ReadonlyArray<readonly [number, number, number]> =>
  [7, 8, 9].flatMap((x) => Array.from({ length: toZ - fromZ + 1 }, (_, index) => [x, y, fromZ + index] as const))
const wall = (z: number): ReadonlyArray<readonly [number, number, number]> =>
  [7, 8, 9].flatMap((x) => [199, 200, 201, 202, 203].map((y) => [x, y, z] as const))

describe('where an ender pearl puts its thrower', () => {
  it('flies its whole reach from the highest block of the world', async () => {
    const { landed, suffocation } = await throwPearl(NORTH, { from: { ...FEET, y: 255 }, chunks: [0, -1] })

    expect(landed.y).toBeCloseTo(255, 6)
    expect(landed.z).toBeCloseTo(FEET.z - ENDER_PEARL_MAX_DISTANCE, 6)
    expect(suffocation).toEqual([])
  })

  it.each([
    ['within reach', 11],
    ['out of reach', 2],
  ])('stops in front of a wall %s, without suffocating', async (_name, z) => {
    const { landed, suffocation } = await throwPearl(NORTH, { blocks: wall(z) })

    expect(landed.z).toBeGreaterThanOrEqual(z + 1.3 - 1e-9)
    expect(landed.z).toBeLessThan(z + 1.45)
    expect(landed).toMatchObject({ x: FEET.x, y: FEET.y })
    expect(suffocation).toEqual([])
  })

  it('stands on the ground it hits', async () => {
    const { landed, suffocation } = await throwPearl(
      { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 },
      { blocks: layer(195, 0, 15) },
    )

    expect(landed.y).toBeGreaterThanOrEqual(196 - 1e-9)
    expect(landed.y).toBeLessThan(196.3)
    expect(landed.z).toBeGreaterThan(8.9)
    expect(landed.z).toBeLessThan(9.3)
    expect(suffocation).toEqual([])
  })

  it('keeps its height along a tunnel two blocks high', async () => {
    const { landed, suffocation } = await throwPearl(NORTH, { blocks: [...layer(199, 0, 15), ...layer(202, 0, 15), ...wall(2)] })

    expect(landed.y).toBe(FEET.y)
    expect(landed.z).toBeGreaterThanOrEqual(3.3 - 1e-9)
    expect(landed.z).toBeLessThan(3.45)
    expect(suffocation).toEqual([])
  })

  it('takes the thrower past a slab that only the pearl clears', async () => {
    const { landed, suffocation } = await throwPearl(NORTH, { from: { ...FEET, y: 200.1 }, blocks: layer(201, 8, 8), type: 'stone_slab' })

    expect(landed.z).toBeGreaterThanOrEqual(0.3 - 1e-9)
    expect(landed.z).toBeLessThan(0.45)
    expect(suffocation).toEqual([])
  })

  it('flies its whole range through open air', async () => {
    const { landed } = await throwPearl(NORTH, { chunks: [0, -1] })

    expect(landed).toMatchObject({ x: FEET.x, y: FEET.y })
    expect(landed.z).toBeCloseTo(FEET.z - ENDER_PEARL_MAX_DISTANCE, 5)
  })

  it('stops before a chunk that is not loaded', async () => {
    const { landed } = await throwPearl(NORTH, {})

    expect(landed.z).toBeGreaterThanOrEqual(0.3 - 1e-9)
    expect(landed.z).toBeLessThan(0.45)
  })

  it('does not pass a wall that is already against the thrower', async () => {
    const { landed, suffocation } = await throwPearl(NORTH, { from: { ...FEET, z: 12.3 }, blocks: wall(11) })

    expect(landed.z).toBeGreaterThanOrEqual(12.3 - 1e-9)
    expect(landed.z).toBeLessThan(12.45)
    expect(suffocation).toEqual([])
  })

  it('leaves the thrower in place when thrown at their own feet', async () => {
    const { landed, suffocation } = await throwPearl({ x: 0, y: -1, z: 0 }, { blocks: layer(199, 0, 15) })

    expect(landed).toMatchObject({ x: FEET.x, z: FEET.z })
    expect(landed.y).toBeGreaterThanOrEqual(FEET.y - 1e-9)
    expect(landed.y).toBeLessThan(FEET.y + 0.1)
    expect(suffocation).toEqual([])
  })

  const aimed = (yawDegrees: number, pitchDegrees: number): Point => {
    const [yaw, pitch] = [yawDegrees, pitchDegrees].map((degrees) => degrees * Math.PI / 180) as [number, number]
    return { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) }
  }

  it.each([-3, -1, -0.5, 0.5, 0.9])('travels along a low tunnel when thrown at a pitch of %s degrees', async (pitch) => {
    const { landed, suffocation } = await throwPearl(aimed(0, pitch), {
      blocks: [...layer(199, 0, 15), ...layer(202, 0, 15), ...wall(2)],
    })

    expect(landed.z).toBeGreaterThanOrEqual(3.3 - 1e-9)
    expect(landed.z).toBeLessThan(3.45)
    expect(landed.y).toBeGreaterThanOrEqual(200 - 1e-9)
    expect(landed.y).toBeLessThanOrEqual(200.2 + 1e-9)
    expect(suffocation).toEqual([])
  })

  it.each([0.5, 1])('travels along a wall it is thrown slightly into, at a yaw of %s degrees', async (yaw) => {
    const side = Array.from({ length: 16 }, (_, z) => [200, 201, 202].map((y) => [7, y, z] as const)).flat()
    const { landed, suffocation } = await throwPearl(aimed(yaw, 0), { from: { ...FEET, x: 8.4 }, blocks: [...side, ...wall(2)] })

    expect(landed.z).toBeGreaterThanOrEqual(3.3 - 1e-9)
    expect(landed.z).toBeLessThan(3.45)
    expect(landed.x).toBeGreaterThanOrEqual(8.3 - 1e-9)
    expect(suffocation).toEqual([])
  })
})
