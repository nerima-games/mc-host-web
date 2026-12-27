import { position, PositionAxis } from '@nerima-games/mc-kernel'
import type { DrawPort } from '@nerima-games/mc-render'
import { Effect } from 'effect'

type Camera = Parameters<DrawPort['draw']>[0]

const TICK_SECS = 0.05
/** Blocks per tick. A walk already reaches it, so a sprint sways faster but no wider. */
const MAX_STRENGTH = 0.1
const FOLLOW_PER_TICK = 0.4
const STILL = 0.0005
/** Half turns of the sway for each block walked. */
const HALF_TURNS_PER_BLOCK = 0.6
const SIDE_PER_STRENGTH = 0.5
const ROLL_PER_STRENGTH = 3 * (Math.PI / 180)
/** Farther than any step in one frame, so it is a teleport. */
const TELEPORT_BLOCKS = 2

export const bobbedCamera = (camera: Camera, walkedBlocks: number, strength: number): Camera => {
  if (strength === 0) return camera
  const angle = walkedBlocks * HALF_TURNS_PER_BLOCK * Math.PI
  const sway = Math.sin(angle) * strength
  const { x: pitch, y: yaw, z: roll, order } = camera.rotation
  const right = sway * SIDE_PER_STRENGTH
  return {
    ...camera,
    position: position(
      PositionAxis(camera.position.x + right * Math.cos(yaw)),
      PositionAxis(camera.position.y + Math.abs(Math.cos(angle)) * strength),
      PositionAxis(camera.position.z - right * Math.sin(yaw)),
    ),
    rotation: { x: pitch, y: yaw, z: roll + sway * ROLL_PER_STRENGTH, order },
  }
}

/** Sways the drawn camera while the player walks. The pose that aims is never changed. */
export const createViewBobbing = (
  canvas: Pick<HTMLCanvasElement, 'setAttribute'>,
  options: {
    readonly enabled: () => boolean
    readonly walking: () => boolean
  },
) => {
  let frameSecs = 0
  let previous: Camera['position'] | undefined
  let walkedBlocks = 0
  let strength = 0
  // The simulation moves the player in fixed ticks, so one drawn frame may hold no movement or two ticks of it.
  let windowSecs = 0
  let windowBlocks = 0
  let target = 0

  const advance = (eye: Camera['position']): void => {
    const moved = previous === undefined ? 0 : Math.hypot(eye.x - previous.x, eye.z - previous.z)
    previous = eye
    if (!options.enabled()) {
      strength = 0
      target = 0
      return
    }
    const step = options.walking() && moved < TELEPORT_BLOCKS ? moved : 0
    walkedBlocks += step
    windowBlocks += step
    windowSecs += frameSecs
    if (windowSecs >= TICK_SECS) {
      target = Math.min(MAX_STRENGTH, windowBlocks * (TICK_SECS / windowSecs))
      windowSecs = 0
      windowBlocks = 0
    }
    strength += (target - strength) * (1 - (1 - FOLLOW_PER_TICK) ** (frameSecs / TICK_SECS))
    if (target === 0 && strength < STILL) strength = 0
  }

  return {
    /** Run once per render frame, before the stage that draws. */
    frame: (deltaSecs: number): void => { frameSecs = deltaSecs },
    drawPort: (inner: DrawPort): DrawPort => ({
      ...inner,
      draw: (camera) => Effect.suspend(() => {
        advance(camera.position)
        canvas.setAttribute('data-view-bobbing', strength.toFixed(3))
        return inner.draw(bobbedCamera(camera, walkedBlocks, strength))
      }),
    }),
  }
}
