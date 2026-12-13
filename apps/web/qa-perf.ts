import { Effect, Schema } from 'effect'
import { PositionAxis, QaOperationNameSchema, type QaOperation } from '@nerima-games/mc-kernel'
import type { OwnerBackedWorld } from './owner-backed-services'
import { makeQaNamespaces, makeQaOperation } from './qa-surface'

type HeapPerformance = { readonly memory?: { readonly usedJSHeapSize: number } }

export const makePerfNamespace = (performance: HeapPerformance): ReturnType<typeof makeQaNamespaces> => {
  return makeQaNamespaces([{
    namespace: 'perf', command: {}, observe: {
      memory: makeQaOperation('memory', Schema.Null, () => {
        const nowBytes = performance.memory?.usedJSHeapSize ?? null
        return { available: nowBytes !== null, startBytes: null, nowBytes, ratio: null }
      }),
    },
  }])
}

export const makePerfDebugNamespace = (deps: {
  readonly world: OwnerBackedWorld
  readonly atFrameBoundaryEffect: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly resetSimState: (physicsEnabled: boolean) => void
  readonly markSessionDirty: () => void
}): ReturnType<typeof makeQaNamespaces> => {
  const input = Schema.Struct({ dx: Schema.Finite, dz: Schema.Finite })
  const teleport: QaOperation<typeof input, typeof Schema.Unknown, unknown> = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('teleport'), input, output: Schema.Unknown,
    run: ({ dx, dz }) => deps.atFrameBoundaryEffect(Effect.gen(function* () {
      const pose = yield* deps.world.player.pose
      const dimension = yield* deps.world.player.dimension
      const feetPosition = yield* Effect.try({ try: () => ({ ...pose.feetPosition, x: PositionAxis(pose.feetPosition.x + dx), z: PositionAxis(pose.feetPosition.z + dz) }), catch: (error) => error })
      yield* deps.world.player.restore({ ...pose, feetPosition }, dimension)
      deps.resetSimState(true)
      deps.markSessionDirty()
      return yield* deps.world.player.pose
    })),
  }
  return makeQaNamespaces([{ namespace: 'perf.debug', observe: {}, command: { teleport } }])
}
