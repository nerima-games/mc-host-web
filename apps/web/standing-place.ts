import { BlockAxis, blockPosition, blockTypeOfId, type BlockType } from '@nerima-games/mc-kernel'
import { PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '@nerima-games/mc-physics'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'

import type { DimensionChunkContext } from './chunk-streaming'
import { hostBlockShapesAt } from './entrypoints/host-physics'

export type Point = Readonly<{ x: number; y: number; z: number }>
type Box = Readonly<{ minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>
export type CollisionBoxes = Readonly<{
  read: (x: number, y: number, z: number) => Effect.Effect<ReadonlyArray<Box>>
}>

const CONTACT_EPSILON = 1e-9
const HARMFUL_BLOCKS: ReadonlySet<BlockType | undefined> = new Set<BlockType>(['lava', 'fire', 'cactus'])

const overlaps = (minA: number, maxA: number, minB: number, maxB: number): boolean =>
  Math.min(maxA, maxB) - Math.max(minA, minB) > CONTACT_EPSILON

export const collisionBoxesOf = (chunkStore: DimensionChunkContext['chunkStore'], cache = false): CollisionBoxes => {
  const cells = new Map<string, ReadonlyArray<Box>>()
  return {
    read: (x, y, z) => Effect.sync(() => {
      if (y < 0 || y >= CHUNK_HEIGHT) return []
      const key = `${String(x)},${String(y)},${String(z)}`
      const known = cache ? cells.get(key) : undefined
      if (known !== undefined) return known
      const shapes = Result.getOrThrow(hostBlockShapesAt(chunkStore, x, y, z))
      if (cache) cells.set(key, shapes)
      return shapes
    }),
  }
}

export const supportsFeet = (shapes: ReadonlyArray<Box>, feet: Point): boolean => shapes.some((shape) =>
  feet.x - PLAYER_HALF_WIDTH < shape.maxX && feet.x + PLAYER_HALF_WIDTH > shape.minX
  && feet.z - PLAYER_HALF_WIDTH < shape.maxZ && feet.z + PLAYER_HALF_WIDTH > shape.minZ
  && Math.abs(feet.y - shape.maxY) <= CONTACT_EPSILON,
)

export const hasSupportAt = (boxes: CollisionBoxes, feet: Point): Effect.Effect<boolean> => Effect.gen(function* () {
  for (let x = Math.floor(feet.x - PLAYER_HALF_WIDTH); x < feet.x + PLAYER_HALF_WIDTH; x += 1) {
    for (let z = Math.floor(feet.z - PLAYER_HALF_WIDTH); z < feet.z + PLAYER_HALF_WIDTH; z += 1) {
      for (let y = Math.floor(feet.y) - 1; y <= Math.floor(feet.y); y += 1) {
        if (supportsFeet(yield* boxes.read(x, y, z), feet)) return true
      }
    }
  }
  return false
})

/** Every cell that an upright box of this size, standing on `feet`, reaches into. */
const cellsReached = function* (feet: Point, halfWidth: number, height: number): Generator<readonly [x: number, y: number, z: number]> {
  for (let x = Math.floor(feet.x - halfWidth); x < feet.x + halfWidth; x += 1) {
    for (let y = Math.floor(feet.y); y < feet.y + height; y += 1) {
      for (let z = Math.floor(feet.z - halfWidth); z < feet.z + halfWidth; z += 1) yield [x, y, z]
    }
  }
}

/**
 * Whether an upright box of this size, standing on `feet`, stays clear of every block.
 */
export const fitsAt = (
  boxes: CollisionBoxes,
  feet: Point,
  halfWidth: number = PLAYER_HALF_WIDTH,
  height: number = PLAYER_HALF_HEIGHT * 2,
): Effect.Effect<boolean> => Effect.gen(function* () {
  for (const [x, y, z] of cellsReached(feet, halfWidth, height)) {
    const shapes = yield* boxes.read(x, y, z)
    if (shapes.some((shape) =>
      overlaps(feet.x - halfWidth, feet.x + halfWidth, shape.minX, shape.maxX)
      && overlaps(feet.y, feet.y + height, shape.minY, shape.maxY)
      && overlaps(feet.z - halfWidth, feet.z + halfWidth, shape.minZ, shape.maxZ)
    )) return false
  }
  return true
})

/** Whether a player standing on `feet` fits there and touches nothing that hurts, in the body or underfoot. */
export const isSafePlace = (
  chunkStore: DimensionChunkContext['chunkStore'],
  boxes: CollisionBoxes,
  feet: Point,
): Effect.Effect<boolean> => Effect.gen(function* () {
  if (!(yield* fitsAt(boxes, feet))) return false
  for (const [x, y, z] of cellsReached({ ...feet, y: feet.y - 1 }, PLAYER_HALF_WIDTH, PLAYER_HALF_HEIGHT * 2 + 1)) {
    const reading = yield* chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
    if (reading._tag === 'Block' && HARMFUL_BLOCKS.has(Result.getOrThrow(blockTypeOfId(reading.block)))) return false
  }
  return true
})

/** The accepted floor nearest to `feetY - 1`, at most `reach` blocks away. Of two equally near floors the higher one wins. */
export const nearestFloor = <Failure>(
  accepts: (floorY: number) => Effect.Effect<boolean, Failure>,
  feetY: number,
  reach: number,
): Effect.Effect<number | undefined, Failure> => Effect.gen(function* () {
  for (let offset = 0; offset <= reach; offset += 1) {
    const candidates = offset === 0 ? [feetY - 1] : [feetY - 1 + offset, feetY - 1 - offset]
    for (const floorY of candidates) {
      if (yield* accepts(floorY)) return floorY
    }
  }
  return undefined
})
