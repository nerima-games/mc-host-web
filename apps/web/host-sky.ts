import type { AnimationClockInput, WorldRenderer } from '@nerima-games/mc-render'
import { createSkyRenderer, type SkyRenderer } from '@nerima-games/mc-render/browser'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { Effect } from 'effect'
import * as THREE from 'three'

const DAY_LENGTH_TICKS = 24_000
/** mc-sim starts the day at midnight and mc-render's sky starts it at sunrise. */
const MIDNIGHT_IN_SKY_DAY = 0.75

export type SkyTime = Readonly<{
  clock: Pick<AnimationClockInput, 'simulationTick' | 'partialTick'>
  /** Fraction of a day in [0, 1], as mc-sim's `timeOfDay` reports it. */
  timeOfDay: number
  /** One of the eight phases mc-sim's `moonPhase` counts, 0 being the full moon. */
  moonPhase: number
  dimension: Dimension
}>

export type HostSky = Readonly<{
  sceneObject: SkyRenderer['sceneObject']
  setTime: (time: SkyTime) => void
  /** Moves the sky with the camera that is about to draw. */
  follow: (camera: Pick<Parameters<WorldRenderer['draw']>[0], 'position' | 'rotation'>) => Effect.Effect<void>
  dispose: () => void
}>

export const skyTickOf = (timeOfDay: number): number =>
  Math.floor(((timeOfDay + MIDNIGHT_IN_SKY_DAY) % 1) * DAY_LENGTH_TICKS)

export const createHostSky = (): HostSky => {
  const sky = createSkyRenderer<
    THREE.Texture,
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial,
    THREE.LineBasicMaterial,
    THREE.PointsMaterial
  >(THREE)
  // The clear color already carries the weather, the lightning and the sky of each dimension.
  sky.setBackdropVisible(false)
  const { sceneObject } = sky
  sceneObject.visible = false
  let time: SkyTime | undefined

  return {
    sceneObject,
    setTime: (next) => { time = next },
    follow: (camera) => Effect.suspend(() => {
      if (time === undefined) return Effect.void
      sceneObject.visible = true
      // Every input is built by the host, so a rejection is a host defect.
      return Effect.orDie(Effect.fromResult(sky.update({
        simulationTick: time.clock.simulationTick,
        partialTick: time.clock.partialTick,
        timeOfDayTicks: skyTickOf(time.timeOfDay),
        moonPhase: time.moonPhase,
        dimension: time.dimension,
        cameraPosition: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        cameraYawRadians: camera.rotation.y,
        cameraPitchRadians: camera.rotation.x,
      })))
    }),
    dispose: sky.dispose,
  }
}
