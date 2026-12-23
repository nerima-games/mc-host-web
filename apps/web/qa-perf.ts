import { Effect, Schema } from 'effect'
import { PositionAxis, QaOperationNameSchema, type Position, type QaOperation } from '@nerima-games/mc-kernel'
import type { ChunkUploadState, WorldRendererAttachment } from '@nerima-games/mc-render'
import { desiredChunksAround } from './chunk-streaming'
import type { OwnerBackedWorld } from './owner-backed-services'
import { makeQaNamespaces, makeQaOperation } from './qa-surface'

type HeapPerformance = { readonly memory?: { readonly usedJSHeapSize: number } }

export type PerfColumns = {
  readonly center: { readonly cx: number; readonly cz: number }
  readonly distance: number
  /** Keyed by `${cx},${cz}`. */
  readonly columns: Readonly<Record<string, ChunkUploadState>>
}

type ColumnSource = {
  readonly pose: Effect.Effect<{ readonly feetPosition: Position }, unknown>
  readonly distance: () => number
  readonly attachment: () => Pick<WorldRendererAttachment, 'observeChunk'>
}

const observeColumns = (source: ColumnSource): Effect.Effect<PerfColumns, unknown> => Effect.gen(function* () {
  const { feetPosition } = yield* source.pose
  const distance = source.distance()
  const attachment = source.attachment()
  const columns = yield* Effect.forEach(desiredChunksAround(distance, feetPosition.x, feetPosition.z), (chunk) =>
    Effect.map(attachment.observeChunk(chunk), ({ state }) => [`${chunk.cx},${chunk.cz}`, state] as const))
  return {
    center: { cx: Math.floor(feetPosition.x / 16), cz: Math.floor(feetPosition.z / 16) },
    distance,
    columns: Object.fromEntries(columns),
  }
})

export const makePerfNamespace = (performance: HeapPerformance, source: ColumnSource): ReturnType<typeof makeQaNamespaces> => {
  // Returned as an Effect so that only the dispatcher runs it.
  const columns: QaOperation<typeof Schema.Null, typeof Schema.Unknown, unknown> = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('columns'), input: Schema.Null, output: Schema.Unknown,
    run: () => observeColumns(source),
  }
  return makeQaNamespaces([{
    namespace: 'perf', command: {}, observe: {
      columns,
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
