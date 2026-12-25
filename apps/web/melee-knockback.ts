import { position, PositionAxis, type Position } from '@nerima-games/mc-kernel'
import { changed, UNCHANGED } from '@nerima-games/mc-sim'
import type { MeleeKnockback, solidityFromStore } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'
import type { OwnerBackedEntities } from './owner-backed-services'

type IsBlockSolid = ReturnType<typeof solidityFromStore>

/** mx-gameplay's strength for a plain hit, and how far such a hit shoves: as far as one of its arrows. */
const PLAIN_HIT_STRENGTH = 2.4
const PLAIN_HIT_BLOCKS = 0.35
const STEP_BLOCKS = 0.1
const HALF_WIDTH = 0.3
/** Heights of the two cells a mob as tall as the player fills. */
const BODY_HEIGHTS = [0.5, 1.5] as const

const shovedFrom = (feet: Position, { direction, strength }: MeleeKnockback, isBlockSolid: IsBlockSolid): Position => {
  const blocks = strength / PLAIN_HIT_STRENGTH * PLAIN_HIT_BLOCKS
  if (direction._tag !== 'Away') return position(feet.x, PositionAxis(feet.y + blocks), feet.z)
  const at = (distance: number, height: number): Position => position(
    PositionAxis(feet.x + direction.x * distance),
    PositionAxis(feet.y + height),
    PositionAxis(feet.z + direction.z * distance),
  )
  const isBlocked = (distance: number): boolean => BODY_HEIGHTS.some((height) => {
    const { x, y, z } = at(distance + HALF_WIDTH, height)
    const reading = isBlockSolid({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) })
    return Result.isFailure(reading) || reading.success
  })
  let reached = 0
  for (let step = 1; step <= Math.ceil(blocks / STEP_BLOCKS); step += 1) {
    const next = Math.min(step * STEP_BLOCKS, blocks)
    if (isBlocked(next)) break
    reached = next
  }
  return at(reached, 0)
}

/** Shoves the living mob a melee hit struck, up to the first wall in the way. Answers whether it was still there. */
export const shoveMeleeTarget = (
  entities: Pick<OwnerBackedEntities, 'sweep'>,
  knockback: MeleeKnockback,
  isBlockSolid: IsBlockSolid,
): Effect.Effect<boolean, Effect.Error<ReturnType<OwnerBackedEntities['sweep']>>> => Effect.map(
  entities.sweep((entity) => entity.id !== knockback.id || entity.healthPoints <= 0
    ? { transition: UNCHANGED, emit: undefined }
    : {
        transition: changed({
          feetPosition: shovedFrom(entity.feetPosition, knockback, isBlockSolid),
          healthPoints: entity.healthPoints,
          behaviour: entity.behaviour,
        }),
        emit: entity.id,
      }),
  (struck) => struck.length > 0,
)
