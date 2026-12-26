import { BlockAxis, blockPosition, blockTypeOfId, propertyOfBlockId, type BlockType } from '@nerima-games/mc-kernel'
import { aabbOfCollisionShape, PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '@nerima-games/mc-physics'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'

import type { DimensionChunkContext } from './chunk-streaming'

export type Point = Readonly<{ x: number; y: number; z: number }>
type Box = Readonly<{ minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>
export type CollisionBoxes = Readonly<{
  /** The box of a cell that was read before, or undefined for one that was not. */
  known: (x: number, y: number, z: number) => Box | null | undefined
  read: (x: number, y: number, z: number) => Effect.Effect<Box | null>
}>

const CONTACT_EPSILON = 1e-9
const HARMFUL_BLOCKS: ReadonlySet<BlockType | undefined> = new Set<BlockType>(['lava', 'fire', 'cactus'])
const WHOLE_CELL: Box = { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }

const overlaps = (minA: number, maxA: number, minB: number, maxB: number): boolean =>
  Math.min(maxA, maxB) - Math.max(minA, minB) > CONTACT_EPSILON

const cellKey = (x: number, y: number, z: number): string => `${String(x)},${String(y)},${String(z)}`

/**
 * Reads each cell once. A cell that is not loaded counts as solid, so nobody is put where nothing is known.
 * Above the world there is only air.
 */
export const collisionBoxesOf = (chunkStore: DimensionChunkContext['chunkStore']): CollisionBoxes => {
  const known = new Map<string, Box | null>()
  return {
    known: (x, y, z) => y >= CHUNK_HEIGHT ? null : known.get(cellKey(x, y, z)),
    read: (x, y, z) => y >= CHUNK_HEIGHT
      ? Effect.succeed(null)
      : Effect.map(chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (reading) => {
          const box = reading._tag === 'Block'
            ? aabbOfCollisionShape(Result.getOrThrow(propertyOfBlockId(reading.block, 'collisionShape')))
            : WHOLE_CELL
          known.set(cellKey(x, y, z), box)
          return box
        }),
  }
}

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
 * Starts over after each cell it has to read, which is at most once per cell.
 */
export const fitsAt = (
  boxes: CollisionBoxes,
  feet: Point,
  halfWidth: number = PLAYER_HALF_WIDTH,
  height: number = PLAYER_HALF_HEIGHT * 2,
): Effect.Effect<boolean> => Effect.suspend(() => {
  for (const [x, y, z] of cellsReached(feet, halfWidth, height)) {
    const shape = boxes.known(x, y, z)
    if (shape === undefined) return Effect.flatMap(boxes.read(x, y, z), () => fitsAt(boxes, feet, halfWidth, height))
    if (
      shape !== null
      && overlaps(feet.x - halfWidth, feet.x + halfWidth, x + shape.minX, x + shape.maxX)
      && overlaps(feet.y, feet.y + height, y + shape.minY, y + shape.maxY)
      && overlaps(feet.z - halfWidth, feet.z + halfWidth, z + shape.minZ, z + shape.maxZ)
    ) return Effect.succeed(false)
  }
  return Effect.succeed(true)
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
