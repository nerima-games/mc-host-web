import { type EntityId, type EntityKind } from '@nerima-games/mc-sim'
import {
  BLAZE_KIND,
  CREEPER_KIND,
  ENDERMAN_KIND,
  ENDERMITE_KIND,
  MAX_SPAWN_DISTANCE_BLOCKS,
  SKELETON_KIND,
  SPIDER_KIND,
  ZOMBIE_KIND,
  ZOMBIFIED_PIGLIN_KIND,
} from '@nerima-games/mx-gameplay'

/**
 * The part of an entity snapshot the fixture needs: the id to despawn, the kind
 * to classify, and the feet position to measure the spawn band from.
 */
export type QaHostileEncounterEntity = Readonly<{
  readonly id: EntityId
  readonly kind: EntityKind
  readonly feetPosition: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>
}>

const FIXTURE_KINDS: ReadonlyArray<EntityKind> = [ENDERMAN_KIND, BLAZE_KIND]

const NATURAL_HOSTILE_KINDS: ReadonlyArray<EntityKind> = [
  ZOMBIE_KIND,
  CREEPER_KIND,
  SKELETON_KIND,
  SPIDER_KIND,
  ZOMBIFIED_PIGLIN_KIND,
  ENDERMITE_KIND,
]

const horizontalDistance = (
  left: Readonly<{ readonly x: number; readonly z: number }>,
  right: Readonly<{ readonly x: number; readonly z: number }>,
): number => Math.hypot(left.x - right.x, left.z - right.z)

/**
 * Which NATURAL hostiles must go to clear the ring around a point.
 *
 * Natural spawns land 24-40 blocks away, and the longest follow range among
 * these kinds is 35 blocks (zombie and zombified piglin), so clearing the whole
 * spawn band removes every natural hostile that could reach a player standing
 * at `position`; one beyond the band cannot chase in. `targetNearestHostile`
 * uses this at the destination it teleports the player to, because a natural
 * creeper already standing there would explode during the settle that follows.
 *
 * Enderman and blaze are never returned: they are the fixture's targets, and
 * clearing them here would leave `targetNearestHostile` with no hostile. Natural
 * mobs still spawn afterwards, so later commands face them again.
 */
export const qaNaturalHostileDespawnIds = (
  entities: ReadonlyArray<QaHostileEncounterEntity>,
  position: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>,
): ReadonlyArray<EntityId> => {
  const despawnIds: EntityId[] = []
  for (const entity of entities) {
    if (!NATURAL_HOSTILE_KINDS.includes(entity.kind)) continue
    if (horizontalDistance(entity.feetPosition, position) < MAX_SPAWN_DISTANCE_BLOCKS) {
      despawnIds.push(entity.id)
    }
  }
  return despawnIds
}

/**
 * Which entities the QA full-health hostile fixture must despawn before it
 * spawns its own mob.
 *
 * Both fixture kinds go at any distance: a leftover one would keep
 * `targetNearestHostile` aiming at it instead of the seeded mob, and the E2E
 * command asserts that the snapshot it returns holds exactly one entity of the
 * seeded kind. Natural hostiles inside the spawn band go too, through
 * `qaNaturalHostileDespawnIds`.
 */
export const qaHostileEncounterDespawnIds = (
  entities: ReadonlyArray<QaHostileEncounterEntity>,
  playerFeetPosition: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>,
): ReadonlyArray<EntityId> => {
  const naturalIds = new Set(qaNaturalHostileDespawnIds(entities, playerFeetPosition))
  const despawnIds: EntityId[] = []
  for (const entity of entities) {
    if (FIXTURE_KINDS.includes(entity.kind) || naturalIds.has(entity.id)) {
      despawnIds.push(entity.id)
    }
  }
  return despawnIds
}
