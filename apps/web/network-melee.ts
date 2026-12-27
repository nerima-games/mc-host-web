import { EntityHealthPoints, isEntityId, isEntityKind, position, PositionAxis } from '@nerima-games/mc-kernel'
import type { Entity } from '@nerima-games/mc-sim'
import { DEFAULT_MELEE_REACH, meleeTarget, type MobBehaviour } from '@nerima-games/mx-gameplay'
import type { AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import { Result } from 'effect'

type Vector = Readonly<{ x: number; y: number; z: number }>

/** The nearest server mob on the sight line within melee reach. Walls are the caller's to check. */
export const aimedNetworkMob = (
  entities: Iterable<AuthoritativeEntityState>,
  { origin, direction }: Readonly<{ origin: Vector; direction: Vector }>,
): Readonly<{ entity: AuthoritativeEntityState; distance: number }> | undefined => {
  const states = new Map<string, AuthoritativeEntityState>()
  const candidates: Array<Entity<MobBehaviour>> = []
  for (const entity of entities) {
    if (entity._tag !== 'living') continue
    const id: string = entity.entityId
    if (!isEntityId(id) || !isEntityKind(entity.entityType)) continue
    states.set(id, entity)
    candidates.push({
      id,
      kind: entity.entityType,
      feetPosition: position(PositionAxis(entity.at.x), PositionAxis(entity.at.y), PositionAxis(entity.at.z)),
      healthPoints: EntityHealthPoints(entity.health),
      behaviour: undefined,
    })
  }
  const target = meleeTarget(candidates, {
    requestId: 'network-melee',
    origin: position(PositionAxis(origin.x), PositionAxis(origin.y), PositionAxis(origin.z)),
    direction: position(PositionAxis(direction.x), PositionAxis(direction.y), PositionAxis(direction.z)),
    reach: DEFAULT_MELEE_REACH,
    damage: 0,
  })
  if (Result.isFailure(target) || target.success === undefined) return undefined
  const entity = states.get(target.success.id)
  return entity === undefined ? undefined : { entity, distance: target.success.distance }
}
