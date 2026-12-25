import {
  blockPositionOfPosition,
  position,
  PositionAxis,
  type BlockPosition,
  type CoordinateConversionFailure,
} from '@nerima-games/mc-kernel'
import { EntityRenderLightLevelSchema, type RenderEntity } from '@nerima-games/mc-render'
import type { LightQueueUnderflowError, LightReading } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'

const lightLevel = Schema.decodeUnknownSync(EntityRenderLightLevelSchema)

// Feet on farmland or a slab are inside that block's own cell, which may hold no light.
const LIGHT_PROBE_HEIGHT_BLOCKS = 0.5

const MINIMUM_DAYLIGHT = 0.08
// mc-render rebuilds the geometry of every lit entity when the daylight changes.
const DAYLIGHT_STEPS = 128

// The sun elevations between which mc-render's sky fades from night to day.
const DAYLIGHT_START_ELEVATION = -0.12
const DAYLIGHT_END_ELEVATION = 0.2

/** The daylight of a time of day, from 0.08 at night through dawn and dusk to 1 by day, in steps of 1/128. */
export const renderDaylight = (timeOfDay: number): number => {
  const elevation = Math.sin(Math.PI * 2 * (timeOfDay - 0.25))
  const risen = Math.min(1, Math.max(0,
    (elevation - DAYLIGHT_START_ELEVATION) / (DAYLIGHT_END_ELEVATION - DAYLIGHT_START_ELEVATION)))
  const daylight = risen * risen * (3 - 2 * risen)
  return Math.max(MINIMUM_DAYLIGHT, Math.round(daylight * DAYLIGHT_STEPS) / DAYLIGHT_STEPS)
}

/** Gives each entity the light of the cell it stands in; one outside the loaded world keeps none. */
export const lightEntities = (
  entities: ReadonlyArray<RenderEntity>,
  readLight: (cell: BlockPosition) => Effect.Effect<LightReading, LightQueueUnderflowError>,
): Effect.Effect<ReadonlyArray<RenderEntity>, CoordinateConversionFailure | LightQueueUnderflowError> =>
  Effect.forEach(entities, (entity) => Effect.gen(function* () {
    const { x, y, z } = entity.feetPosition
    const cell = yield* Effect.fromResult(blockPositionOfPosition(
      position(PositionAxis(x), PositionAxis(y + LIGHT_PROBE_HEIGHT_BLOCKS), PositionAxis(z)),
    ))
    const light = yield* readLight(cell)
    return light._tag === 'Light'
      ? { ...entity, blockLight: lightLevel(light.block), skyLight: lightLevel(light.sky) }
      : entity
  }))
