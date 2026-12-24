import { AngleRadians, position, PositionAxis } from '@nerima-games/mc-kernel'
import type { DrawPort } from '@nerima-games/mc-render'
import { targetBlockFromPlayerPose } from '@nerima-games/mc-sim'
import { EYE_LEVEL_OFFSET } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result } from 'effect'

type Camera = Parameters<DrawPort['draw']>[0]

export type Perspective = 'first' | 'third-back' | 'third-front'

const NEXT_PERSPECTIVE: Readonly<Record<Perspective, Perspective>> = {
  first: 'third-back',
  'third-back': 'third-front',
  'third-front': 'first',
}

const THIRD_PERSON_DISTANCE = 4
/** Keeps the near plane out of the wall the camera stops at. */
const WALL_MARGIN = 0.2

type IsSolid = (x: number, y: number, z: number) => boolean

export const perspectiveCamera = (camera: Camera, perspective: Perspective, isSolid: IsSolid): Camera => {
  if (perspective === 'first') return camera
  const { x: pitch, y: yaw, z: roll, order } = camera.rotation
  // The camera moves along `ray` and looks back along it, toward the eye.
  const rayYaw = perspective === 'third-back' ? yaw + Math.PI : yaw
  const rayPitch = perspective === 'third-back' ? -pitch : pitch
  const eye = camera.position
  const hit = Result.getOrThrow(targetBlockFromPlayerPose(
    {
      feetPosition: position(eye.x, PositionAxis(eye.y - EYE_LEVEL_OFFSET), eye.z),
      yawRadians: AngleRadians(rayYaw),
      pitchRadians: AngleRadians(rayPitch),
    },
    THIRD_PERSON_DISTANCE,
    isSolid,
  ))
  const distance = Option.match(hit, {
    onNone: () => THIRD_PERSON_DISTANCE,
    onSome: (target) => Math.max(0, target.distance - WALL_MARGIN),
  })
  const horizontal = Math.cos(rayPitch) * distance
  return {
    ...camera,
    position: position(
      PositionAxis(eye.x - Math.sin(rayYaw) * horizontal),
      PositionAxis(eye.y + Math.sin(rayPitch) * distance),
      PositionAxis(eye.z - Math.cos(rayYaw) * horizontal),
    ),
    rotation: perspective === 'third-back'
      ? camera.rotation
      : { x: -pitch, y: yaw + Math.PI, z: roll, order },
  }
}

export const createHostPerspective = (canvas: Pick<HTMLCanvasElement, 'setAttribute'>) => {
  let perspective: Perspective = 'first'
  canvas.setAttribute('data-perspective', perspective)
  return {
    current: (): Perspective => perspective,
    cycle: (): void => {
      perspective = NEXT_PERSPECTIVE[perspective]
      canvas.setAttribute('data-perspective', perspective)
    },
    drawPort: (inner: DrawPort, isSolid: IsSolid): DrawPort => ({
      ...inner,
      draw: (camera) => Effect.suspend(() => {
        const drawn = perspectiveCamera(camera, perspective, isSolid)
        canvas.setAttribute('data-camera-distance', Math.hypot(
          drawn.position.x - camera.position.x,
          drawn.position.y - camera.position.y,
          drawn.position.z - camera.position.z,
        ).toFixed(2))
        return inner.draw(drawn)
      }),
    }),
  }
}
