import { position, PositionAxis } from '@nerima-games/mc-kernel'
import { AnimationClockInputSchema, createHeldToolRenderer } from '@nerima-games/mc-render'
import { Effect, Schema } from 'effect'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { createHostSky, drawAfterSky, skyTickOf, type SkyTime } from '../apps/web/host-sky'

const camera = {
  position: position(PositionAxis(3), PositionAxis(70), PositionAxis(-4)),
  rotation: { x: 0, y: 0, z: 0, order: 'YXZ' },
} as const
const clock = Schema.decodeUnknownSync(AnimationClockInputSchema)({ simulationTick: 0, partialTick: 0, timeOfDayTicks: 0 })
const midnight: SkyTime = { clock, timeOfDay: 0, moonPhase: 0, dimension: 'overworld' }

const objectsOf = (root: unknown): THREE.Object3D[] => {
  if (!(root instanceof THREE.Object3D)) throw new Error('not a three.js object')
  const objects: THREE.Object3D[] = []
  root.traverse((object) => { objects.push(object) })
  return objects
}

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

  it('puts every layer before the hand, whose Group has render order 0', () => {
    const groups = objectsOf(createHostSky().sceneObject).filter((object) => object instanceof THREE.Group)

    expect(groups.length).toBeGreaterThan(1)
    expect(Math.max(...groups.map((group) => group.renderOrder))).toBeLessThan(0)
  })

  it('draws the held tool and the spyglass mask with the transparent objects', () => {
    const heldTool = createHeldToolRenderer<
      THREE.Texture,
      THREE.BufferGeometry,
      THREE.MeshBasicMaterial,
      THREE.LineBasicMaterial,
      THREE.PointsMaterial
    >(THREE)
    drawAfterSky(heldTool.object)

    const meshes = objectsOf(heldTool.object).filter((object) => object instanceof THREE.Mesh)
    expect(meshes.map((mesh) => mesh.material.transparent)).toEqual([true, true])
  })
})
