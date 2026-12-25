import {
  AngleRadians,
  EntityId,
  position as worldPosition,
  PositionAxis,
  type Dimension,
} from '@nerima-games/mc-kernel'
import { BlocksPerSecond } from '@nerima-games/mc-physics'
import {
  primeTnt,
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  type TntServiceSnapshot,
  type WorldCommitCoordinatorApi,
  type WorldCommitCoordinatorError,
} from '@nerima-games/mc-sim'
import type { DispenserActionPlan, PistonFacing } from '@nerima-games/mx-redstone'
import { Effect, Result } from 'effect'
import type { launchRuntimeProjectile } from './projectile-runtime'

/** Arrows leave a dispenser at 1.1 blocks per tick, at 20 ticks per second. */
const ARROW_SPEED = 22
const ARROW_DAMAGE = 3
const ARROW_KNOCKBACK = 0.35
const ARROW_START_DISTANCE = 0.75

const AIM = {
  north: { x: 0, y: 0, z: -1, yaw: 0, pitch: 0 },
  south: { x: 0, y: 0, z: 1, yaw: Math.PI, pitch: 0 },
  west: { x: -1, y: 0, z: 0, yaw: Math.PI / 2, pitch: 0 },
  east: { x: 1, y: 0, z: 0, yaw: -Math.PI / 2, pitch: 0 },
  up: { x: 0, y: 1, z: 0, yaw: 0, pitch: -Math.PI / 2 },
  down: { x: 0, y: -1, z: 0, yaw: 0, pitch: Math.PI / 2 },
} as const

export type FireDispenser = (
  action: Exclude<DispenserActionPlan['_tag'], 'EjectItem'>,
  dimension: Dimension,
  position: { readonly x: number; readonly y: number; readonly z: number },
  facing: PistonFacing,
) => Effect.Effect<void, WorldCommitCoordinatorError>

const freeTntId = ({ tnts }: TntServiceSnapshot): EntityId => {
  const taken = new Set<string>(tnts.map(({ id }) => id))
  let number = 1
  while (taken.has(`dispenser:tnt:${String(number)}`)) number += 1
  return EntityId(`dispenser:tnt:${String(number)}`)
}

export const makeFireDispenser = (deps: {
  readonly coordinator: Pick<WorldCommitCoordinatorApi, 'commitFromSnapshot'>
  readonly launch: (arrow: Parameters<typeof launchRuntimeProjectile>[1]) => void
}): FireDispenser => (action, dimension, position, facing) => {
  const aim = AIM[facing]
  const ahead = (distance: number) => worldPosition(
    PositionAxis(position.x + 0.5 + aim.x * distance),
    PositionAxis(position.y + 0.5 + aim.y * distance),
    PositionAxis(position.z + 0.5 + aim.z * distance),
  )
  if (action === 'SpawnArrow') {
    return Effect.sync(() => {
      deps.launch({
        dimension,
        position: ahead(ARROW_START_DISTANCE),
        yawRadians: AngleRadians(aim.yaw),
        pitchRadians: AngleRadians(aim.pitch),
        speed: BlocksPerSecond(ARROW_SPEED),
        damage: ARROW_DAMAGE,
        knockback: ARROW_KNOCKBACK,
      })
    })
  }
  return Effect.asVoid(deps.coordinator.commitFromSnapshot(
    TNT_REPLICATED_OWNER_ID,
    TntServiceSnapshotSchema,
    ({ revision, state }) => Effect.sync(() => ({
      expectedRevision: revision,
      expectedDimensions: [],
      changes: [{
        ownerId: TNT_REPLICATED_OWNER_ID,
        state: {
          tnts: [...state.tnts, {
            id: freeTntId(state), dimension, center: ahead(1), state: Result.getOrThrow(primeTnt()),
          }],
        },
      }],
    })),
  ))
}
