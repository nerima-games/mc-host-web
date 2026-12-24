import { BlockPositionSchema, QaOperationNameSchema, type DimensionIdSchema, type QaOperation } from '@nerima-games/mc-kernel'
import { observeSignalLevel, type RedstoneWorldRuntimeService } from '@nerima-games/mx-redstone'
import { Effect, Option, Schema } from 'effect'
import { makeQaNamespaces } from './qa-surface'

export const makeRedstoneNamespace = (deps: {
  readonly redstoneRuntime: RedstoneWorldRuntimeService
  readonly dimension: Effect.Effect<typeof DimensionIdSchema.Type, unknown>
  readonly atFrameBoundaryEffect: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>
}): ReturnType<typeof makeQaNamespaces> => {
  /** Signal level (0 to 15) at a cell of the player's dimension, or null when no redstone component is there. */
  const powerAt: QaOperation<typeof BlockPositionSchema, typeof Schema.Unknown, unknown> = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('powerAt'), input: BlockPositionSchema, output: Schema.Unknown,
    run: (position) => deps.atFrameBoundaryEffect(Effect.gen(function* () {
      const dimension = yield* deps.dimension
      return Option.getOrNull(yield* observeSignalLevel(deps.redstoneRuntime, dimension, position))
    })),
  }
  return makeQaNamespaces([{ namespace: 'redstone', command: {}, observe: { powerAt } }])
}
