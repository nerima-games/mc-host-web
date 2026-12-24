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

/** The daylight of a time of day, from 0.08 at night to 1 at noon, in steps of 1/128. */
export const renderDaylight = (timeOfDay: number): number =>
  Math.max(
    MINIMUM_DAYLIGHT,
    Math.round(Math.sin(Math.PI * 2 * (timeOfDay - 0.25)) * DAYLIGHT_STEPS) / DAYLIGHT_STEPS,
  )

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
