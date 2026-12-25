import { position, PositionAxis, type DeltaTimeSecs, type Position } from '@nerima-games/mc-kernel'
import {
  BlocksPerSecond,
  BlocksPerSecondSquared,
  CentreY,
  stepBody,
  type ResolveError,
  type ResolveOptions,
} from '@nerima-games/mc-physics'
import { Result } from 'effect'

type Velocity = Readonly<{ x: number; y: number; z: number }>

/** Moves a swimmer against block collision. The swimming rule already holds gravity. */
export const moveSwimmer = (
  feet: Position,
  velocity: Velocity,
  deltaSecs: DeltaTimeSecs,
  resolve: ResolveOptions,
): Result.Result<Readonly<{
  feetPosition: Position
  velocity: Readonly<{ x: BlocksPerSecond; y: BlocksPerSecond; z: BlocksPerSecond }>
}>, ResolveError> => Result.map(
  stepBody({
    kind: 'dynamic',
    x: feet.x,
    y: CentreY(feet.y + resolve.halfHeight),
    z: feet.z,
    vx: BlocksPerSecond(velocity.x),
    vy: BlocksPerSecond(velocity.y),
    vz: BlocksPerSecond(velocity.z),
  }, deltaSecs, resolve, { gravityY: BlocksPerSecondSquared(0) }),
  ({ body }) => ({
    feetPosition: position(body.x, PositionAxis(body.y - resolve.halfHeight), body.z),
    velocity: { x: body.vx, y: body.vy, z: body.vz },
  }),
)
