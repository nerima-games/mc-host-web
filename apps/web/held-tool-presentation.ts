import { spyglassPresentation, type HeldToolViewEncoded } from '@nerima-games/mc-render'
import type { Dimension } from '@nerima-games/mc-kernel'
import type { HeldToolError, HeldToolView } from '@nerima-games/mx-gameplay'
import type { HeldToolScreenInputEncoded } from '@nerima-games/mx-ui'
import { Result } from 'effect'

export type HeldToolPresentation = Readonly<{
  screen: HeldToolScreenInputEncoded
  render: HeldToolViewEncoded
  fovScale: number
  sensitivityScale: number
}>

export const heldToolPresentation = (
  observation: Result.Result<HeldToolView, HeldToolError>,
  dimension: Dimension,
): HeldToolPresentation => {
  if (Result.isFailure(observation)) {
    const compass = observation.failure.kind === 'world-spawn-unavailable'
    return {
      screen: compass ? { kind: 'compass', compass: { kind: 'spinning' } } : { kind: 'mapUnavailable' },
      render: compass ? { kind: 'compass', compass: { kind: 'spinning' } } : { kind: 'none' },
      fovScale: 1,
      sensitivityScale: 1,
    }
  }
  const view = observation.success
  switch (view.kind) {
    case 'map':
      return { screen: { kind: 'map' }, render: { kind: 'map', map: view.map, player: view.player, playerDimension: dimension }, fovScale: 1, sensitivityScale: 1 }
    case 'compass': {
      const compass = view.compass.kind === 'target'
        ? { kind: 'target' as const, bearingRadians: view.compass.bearingRadians }
        : { kind: 'spinning' as const }
      return {
        screen: { kind: 'compass', compass },
        render: { kind: 'compass', compass: compass.kind === 'target' ? { ...compass, bearingRadians: -compass.bearingRadians } : compass },
        fovScale: 1, sensitivityScale: 1,
      }
    }
    case 'spyglass': {
      const scale = Result.getOrThrow(spyglassPresentation(view.active))
      return { screen: view, render: view, fovScale: scale.fovScale, sensitivityScale: scale.sensitivityScale }
    }
    case 'clock':
    case 'none':
      return { screen: view, render: view, fovScale: 1, sensitivityScale: 1 }
  }
}
