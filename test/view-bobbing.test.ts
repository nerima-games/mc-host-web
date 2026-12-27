import { MonotonicTimeSecs, position, PositionAxis } from '@nerima-games/mc-kernel'
import type { DrawPort } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'

import { bobbedCamera, createViewBobbing } from '../apps/web/view-bobbing'

type Camera = Parameters<DrawPort['draw']>[0]

const WALK_SPEED = 4.317

const cameraAt = (z: number, yaw = 0): Camera => ({
  position: position(PositionAxis(0), PositionAxis(65.62), PositionAxis(z)),
  rotation: { x: 0.2, y: yaw, z: 0, order: 'YXZ' },
  sourceCapturedAtSecs: MonotonicTimeSecs(0),
})

const makeScene = () => {
  const state = { enabled: true, walking: true, z: 0 }
  const attributes = new Map<string, string>()
  const drawn: Array<Camera> = []
  const bobbing = createViewBobbing(
    { setAttribute: (name, value) => { attributes.set(name, value) } },
    { enabled: () => state.enabled, walking: () => state.walking },
  )
  const port = bobbing.drawPort({
    draw: (camera: Camera) => Effect.sync(() => { drawn.push(camera) }),
  } as unknown as DrawPort)
  const strength = (): number => Number(attributes.get('data-view-bobbing'))
  /** Draws `secs` of movement, made in the simulation's 0.05 s ticks, and returns how far each drawn camera is from the eye. */
  const move = (secs: number, blocksPerSec: number, framesPerSec = 60) => {
    drawn.length = 0
    const strengths: Array<number> = []
    const from = state.z
    const eyes = Array.from({ length: Math.round(secs * framesPerSec) }, (_, index) => {
      state.z = from - Math.floor((index + 1) / framesPerSec / 0.05 + 1e-9) * 0.05 * blocksPerSec
      const eye = cameraAt(state.z)
      bobbing.frame(1 / framesPerSec)
      Effect.runSync(port.draw(eye))
      strengths.push(strength())
      return eye
    })
    return eyes.map((eye, index) => {
      const camera = drawn[index]!
      return {
        same: camera === eye,
        side: camera.position.x - eye.position.x,
        up: camera.position.y - eye.position.y,
        roll: camera.rotation.z,
        strength: strengths[index]!,
      }
    })
  }
  return { state, move, strength }
}

describe('view bobbing', () => {
  it('sways to both sides, never below the eye, and at most a tenth of a block up', () => {
    const { move } = makeScene()
    const offsets = move(3, WALK_SPEED)

    expect(Math.max(...offsets.map(({ side }) => side))).toBeCloseTo(0.05, 2)
    expect(Math.min(...offsets.map(({ side }) => side))).toBeCloseTo(-0.05, 2)
    expect(Math.min(...offsets.map(({ up }) => up))).toBeGreaterThanOrEqual(0)
    expect(Math.max(...offsets.map(({ up }) => up))).toBeCloseTo(0.1, 2)
    expect(Math.max(...offsets.map(({ up }) => up))).toBeLessThan(0.1 + 1e-9)
    expect(Math.max(...offsets.map(({ roll }) => Math.abs(roll)))).toBeLessThan(0.3 * (Math.PI / 180) + 1e-9)
  })

  it.each([20, 24, 60, 144])('holds the same strength at %i frames per second, though most frames may hold no tick', (framesPerSec) => {
    const { move } = makeScene()
    move(1, WALK_SPEED, framesPerSec)
    for (const { strength } of move(1, WALK_SPEED, framesPerSec)) expect(strength).toBeCloseTo(0.1, 2)
  })

  it('sways less while sneaking, and settles on the exact eye after the player stops', () => {
    const { move, strength } = makeScene()
    move(2, 1.3)
    expect(strength()).toBeCloseTo(0.065, 2)
    expect(move(1, 0).at(-1)?.same).toBe(true)
    expect(strength()).toBe(0)
  })

  it('draws the eye itself in the frame the setting or the motion preference turns it off', () => {
    const { state, move } = makeScene()
    move(1, WALK_SPEED)
    state.enabled = false
    expect(move(0.5, WALK_SPEED).every(({ same }) => same)).toBe(true)
  })

  it('settles in the air within a second, and stays still after a teleport', () => {
    const { state, move } = makeScene()
    move(1, WALK_SPEED)
    state.walking = false
    expect(move(1, WALK_SPEED).at(-1)?.same).toBe(true)
    state.walking = true
    state.z = 500
    expect(move(0.5, 0).every(({ same }) => same)).toBe(true)
  })

  it('sways across the direction the player faces and keeps the pitch and the yaw', () => {
    const eye = cameraAt(0, Math.PI / 2)
    const quarterTurn = 0.5 / 0.6
    const camera = bobbedCamera(eye, quarterTurn, 0.1)

    expect(camera.position.x).toBeCloseTo(0)
    expect(camera.position.z).toBeCloseTo(-0.05)
    expect(camera.rotation).toMatchObject({ x: eye.rotation.x, y: eye.rotation.y })
  })
})
