import {
  ENDER_PEARL_MAX_DISTANCE,
  EYE_LEVEL_OFFSET,
  PLAYER_HALF_HEIGHT,
  PLAYER_HALF_WIDTH,
} from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'

import type { DimensionChunkContext } from './chunk-streaming'
import { collisionBoxesOf, fitsAt, type Point } from './standing-place'

const PEARL_HALF_WIDTH = 0.125
const STEP_BLOCKS = 0.1
const FLIGHT_STEPS = Math.round(ENDER_PEARL_MAX_DISTANCE / STEP_BLOCKS)
const DISTANCE_EPSILON = 1e-6
const SIDE_SHIFT = PLAYER_HALF_WIDTH - PEARL_HALF_WIDTH
const LOWEST_RAISE = EYE_LEVEL_OFFSET + PEARL_HALF_WIDTH - PLAYER_HALF_HEIGHT * 2
const HIGHEST_RAISE = EYE_LEVEL_OFFSET - PEARL_HALF_WIDTH
const RAISE_STEP = 0.1

/** How far the body may move from "eyes at the pearl" and still hold the whole pearl, nearest first. */
const RAISES = [
  0,
  LOWEST_RAISE,
  ...Array.from({ length: Math.floor(HIGHEST_RAISE / RAISE_STEP) }, (_, index) => (index + 1) * RAISE_STEP),
  HIGHEST_RAISE,
]
const SHIFTS = [
  [0, 0],
  [SIDE_SHIFT, 0], [-SIDE_SHIFT, 0], [0, SIDE_SHIFT], [0, -SIDE_SHIFT],
  [SIDE_SHIFT, SIDE_SHIFT], [SIDE_SHIFT, -SIDE_SHIFT], [-SIDE_SHIFT, SIDE_SHIFT], [-SIDE_SHIFT, -SIDE_SHIFT],
] as const

/**
 * How a pearl thrown from `feet` along the unit vector `direction` moves the thrower: to the farthest
 * place on its path, up to the first block in its way, where the whole body fits around the pearl.
 */
export const enderPearlFlight = (
  chunkStore: DimensionChunkContext['chunkStore'],
  feet: Point,
  direction: Point,
): Effect.Effect<Readonly<{ direction: Point; distance: number }>> => Effect.gen(function* () {
  const boxes = collisionBoxesOf(chunkStore, true)
  const fits = (offset: Point, halfWidth?: number, height?: number): Effect.Effect<boolean> =>
    fitsAt(boxes, { x: feet.x + offset.x, y: feet.y + offset.y, z: feet.z + offset.z }, halfWidth, height)
  const flownBy = (step: number): Point => ({
    x: direction.x * step * STEP_BLOCKS,
    y: direction.y * step * STEP_BLOCKS,
    z: direction.z * step * STEP_BLOCKS,
  })

  let steps = 0
  while (steps < FLIGHT_STEPS) {
    const flown = flownBy(steps + 1)
    if (!(yield* fits({ ...flown, y: flown.y + HIGHEST_RAISE }, PEARL_HALF_WIDTH, PEARL_HALF_WIDTH * 2))) break
    steps += 1
  }
  for (; steps > 0; steps -= 1) {
    const flown = flownBy(steps)
    for (const raise of RAISES) {
      for (const [shiftX, shiftZ] of SHIFTS) {
        const offset = { x: flown.x + shiftX, y: flown.y + raise, z: flown.z + shiftZ }
        const distance = Math.hypot(offset.x, offset.y, offset.z)
        if (
          distance <= ENDER_PEARL_MAX_DISTANCE + DISTANCE_EPSILON
          && (yield* fits(offset))
        ) return { direction: distance > 0 ? offset : direction, distance }
      }
    }
  }
  return { direction, distance: 0 }
})
