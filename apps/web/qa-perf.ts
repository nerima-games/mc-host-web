import { Effect, Result, Schema } from 'effect'
import { BlockAxis, BlockId, PositionAxis, QaOperationNameSchema, blockPosition, defaultBlockState, encodeBlockState, type Position, type QaOperation } from '@nerima-games/mc-kernel'
import type { ChunkMeshStatistics, ChunkUploadState, QualityPreset, WorldRenderer, WorldRendererAttachment } from '@nerima-games/mc-render'
import { blockIndex, chunkSnapshotOf } from '@nerima-games/mc-worldgen'
import { desiredChunksAround, type DimensionChunkContext } from './chunk-streaming'
import type { GpuObservation } from './entrypoints/host-frame-metrics'
import type { HostGraphicsQuality } from './entrypoints/host-graphics-quality'
import type { PostProcessingObservation } from './entrypoints/host-post-processing'
import type { OwnerBackedWorld } from './owner-backed-services'
import type { SessionSaveCoordinator } from './session-save-coordinator'
import { makeQaNamespaces, makeQaOperation } from './qa-surface'

type HeapPerformance = { readonly memory?: { readonly usedJSHeapSize: number } }

export type PerfColumns = {
  readonly center: { readonly cx: number; readonly cz: number }
  readonly distance: number
  /** Keyed by `${cx},${cz}`. */
  readonly columns: Readonly<Record<string, ChunkUploadState>>
}

/** The renderer's chunks in the last drawn frame. `null` before the first one. */
export type PerfChunks = {
  readonly meshed: number
  readonly visible: number
  readonly culled: number
  /** `null` while there is no chunk to cull. */
  readonly cullRatio: number | null
} | null

/** Keyed by `${cx},${cz}`; a column with no applied geometry is absent. */
export type PerfMeshes = {
  readonly center: PerfColumns['center']
  readonly meshes: Readonly<Record<string, ChunkMeshStatistics>>
}

type ColumnSource = {
  readonly frameStatistics: WorldRenderer['frameStatistics']
  readonly pose: Effect.Effect<{ readonly feetPosition: Position }, unknown>
  readonly distance: () => number
  readonly attachment: () => Pick<WorldRendererAttachment, 'observeChunk' | 'chunkStatistics'>
}

export type PerfGraphics = PostProcessingObservation & { readonly preset: QualityPreset }

type GraphicsSource = {
  readonly graphicsQuality: Pick<HostGraphicsQuality, 'preset' | 'adaptive'>
  readonly observePostProcessing: () => PostProcessingObservation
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

const observeChunks = (source: ColumnSource): Effect.Effect<PerfChunks> =>
  Effect.map(source.frameStatistics, (statistics) => {
    if (statistics === undefined) return null
    const { totalChunks: meshed, visibleChunks: visible } = statistics
    const culled = meshed - visible
    return { meshed, visible, culled, cullRatio: meshed === 0 ? null : culled / meshed }
  })

const observeMeshes = (source: ColumnSource): Effect.Effect<PerfMeshes, unknown> => Effect.gen(function* () {
  const { feetPosition } = yield* source.pose
  const attachment = source.attachment()
  const meshes = yield* Effect.forEach(desiredChunksAround(source.distance(), feetPosition.x, feetPosition.z), (chunk) =>
    Effect.map(attachment.chunkStatistics(chunk), (statistics) =>
      statistics === undefined ? [] : [[`${chunk.cx},${chunk.cz}`, statistics] as const]))
  return {
    center: { cx: Math.floor(feetPosition.x / 16), cz: Math.floor(feetPosition.z / 16) },
    meshes: Object.fromEntries(meshes.flat()),
  }
})

export const makePerfNamespace = (performance: HeapPerformance, source: ColumnSource, gpu: () => GpuObservation, { graphicsQuality, observePostProcessing }: GraphicsSource): ReturnType<typeof makeQaNamespaces> => {
  // Returned as an Effect so that only the dispatcher runs it.
  const reading = (name: string, run: () => Effect.Effect<unknown, unknown>): QaOperation<typeof Schema.Null, typeof Schema.Unknown, unknown> => ({
    name: Schema.decodeUnknownSync(QaOperationNameSchema)(name), input: Schema.Null, output: Schema.Unknown, run,
  })
  return makeQaNamespaces([{
    namespace: 'perf', command: {}, observe: {
      adaptive: makeQaOperation('adaptive', Schema.Null, graphicsQuality.adaptive),
      columns: reading('columns', () => observeColumns(source)),
      graphics: makeQaOperation('graphics', Schema.Null, (): PerfGraphics => ({ preset: graphicsQuality.preset(), ...observePostProcessing() })),
      gpu: makeQaOperation('gpu', Schema.Null, gpu),
      memory: makeQaOperation('memory', Schema.Null, () => {
        const nowBytes = performance.memory?.usedJSHeapSize ?? null
        return { available: nowBytes !== null, startBytes: null, nowBytes, ratio: null }
      }),
      chunks: reading('chunks', () => observeChunks(source)),
      meshes: reading('meshes', () => observeMeshes(source)),
    },
  }])
}

/** A perf-debug page opened with `holdAutosave` in its URL saves only when asked to. */
export const automaticSaveOf = (
  perfDebug: boolean,
  search: string,
  automatic: (flush: () => void) => void,
): ((flush: () => void) => void) =>
  perfDebug && new URLSearchParams(search).has('holdAutosave') ? () => {} : automatic

export const makePerfDebugNamespace = (deps: {
  readonly world: OwnerBackedWorld
  readonly atFrameBoundaryEffect: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly resetSimState: (physicsEnabled: boolean) => void
  readonly markSessionDirty: () => void
  readonly saveCoordinator: Pick<SessionSaveCoordinator, 'capture' | 'retainChunk'>
  readonly dimensionContext: (dimension: DimensionChunkContext['dimension']) => Pick<DimensionChunkContext, 'chunkStore' | 'worldgenChunkStore'> | undefined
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
  // One cell per chunk: local (0, y, 0).
  const cell = Schema.Struct({ y: Schema.Int, block: Schema.Int })
  const knownChunks = Effect.map(Effect.promise(() => deps.saveCoordinator.capture()), ({ chunks }) => chunks)
  const mark: QaOperation<typeof cell, typeof Schema.Unknown, unknown> = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('mark'), input: cell, output: Schema.Unknown,
    run: ({ y, block }) => Effect.flatMap(knownChunks, (chunks) => deps.atFrameBoundaryEffect(Effect.gen(function* () {
      const id = BlockId(block)
      const code = Result.getOrThrow(Result.flatMap(defaultBlockState(id), (values) => encodeBlockState(id, values)))
      yield* Effect.forEach(chunks, ({ dimension, chunk }) => Effect.gen(function* () {
        const context = deps.dimensionContext(dimension)
        if (context !== undefined && (yield* context.worldgenChunkStore.isLoaded(chunk.coord))) {
          yield* context.chunkStore.setBlock(blockPosition(BlockAxis(chunk.coord.cx * 16), BlockAxis(y), BlockAxis(chunk.coord.cz * 16)), id)
          return
        }
        const changed = chunkSnapshotOf(chunk)
        changed.blocks[blockIndex(0, y, 0)] = id
        changed.blockStates[blockIndex(0, y, 0)] = code
        deps.saveCoordinator.retainChunk({ dimension, chunk: changed })
      }), { discard: true })
      deps.markSessionDirty()
      return null
    }))),
  }
  const marked: QaOperation<typeof cell, typeof Schema.Unknown, unknown> = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('marked'), input: cell, output: Schema.Unknown,
    run: ({ y, block }) => Effect.map(knownChunks, (chunks) =>
      chunks.filter(({ chunk }) => chunk.blocks[blockIndex(0, y, 0)] === block).length),
  }
  return makeQaNamespaces([{ namespace: 'perf.debug', observe: { marked }, command: { teleport, mark } }])
}
