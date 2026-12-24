import { position, PositionAxis } from '@nerima-games/mc-kernel'
import { AnimationClockInputSchema } from '@nerima-games/mc-render'
import { Effect, Schema } from 'effect'
import { describe, expect, it } from 'vitest'

import { createHostSky, skyTickOf, type SkyTime } from '../apps/web/host-sky'

const camera = {
  position: position(PositionAxis(3), PositionAxis(70), PositionAxis(-4)),
  rotation: { x: 0, y: 0, z: 0, order: 'YXZ' },
} as const
const clock = Schema.decodeUnknownSync(AnimationClockInputSchema)({ simulationTick: 0, partialTick: 0, timeOfDayTicks: 0 })
const midnight: SkyTime = { clock, timeOfDay: 0, moonPhase: 0, dimension: 'overworld' }

describe('host sky', () => {
  it.each([[0, 18_000], [0.25, 0], [0.5, 6_000], [0.75, 12_000], [1, 18_000]])(
    'reads mc-sim day fraction %s as sky tick %s',
    (timeOfDay, tick) => { expect(skyTickOf(timeOfDay)).toBe(tick) },
  )

  it('stays hidden until it knows the time, then follows the camera', () => {
    const sky = createHostSky()
    Effect.runSync(sky.follow(camera))
    expect(sky.sceneObject.visible).toBe(false)

    sky.setTime(midnight)
    Effect.runSync(sky.follow(camera))

    expect(sky.sceneObject.visible).toBe(true)
    expect(sky.sceneObject.position).toMatchObject({ x: 3, y: 70, z: -4 })
  })
})
