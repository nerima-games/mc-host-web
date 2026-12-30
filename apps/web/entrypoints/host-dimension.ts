import type { BlockReading } from '../block-reading'
import { MAX_STREAM_CHUNK_CAPACITY } from '../chunk-capacity'
import type { HostBootFailure } from './host-boot'
import type { MutableState } from '../mutable-state'
import { blockPositionOfPosition, ChunkAxis, chunkCoord, chunkCoordOfBlock, DimensionIdSchema, type BlockPosition, type CoordinateConversionFailure, type Position } from '@nerima-games/mc-kernel'
import { chunkKeyOf } from '@nerima-games/mc-render'
import type { ChunkSource } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Cause, Effect, Exit, Result, Schema } from 'effect'
import { showDimensionChunks, type DimensionChunkContext } from '../chunk-streaming'
import { makeDimensionChunkContext, type HostLevelOfDetail } from './host-render'
import type { SessionState } from '../session-persistence'

export const createHostLevelOfDetail = (
  renderDistance: HostLevelOfDetail['renderDistance'],
  pose: Effect.Effect<{ readonly feetPosition: Position }, unknown>,
): HostLevelOfDetail => ({
  renderDistance,
  cameraChunk: () => {
    const { x, z } = Effect.runSync(pose).feetPosition
    return chunkCoord(ChunkAxis(Math.floor(x / 16)), ChunkAxis(Math.floor(z / 16)))
  },
})

export const createInitialHostDimension = (
  worldRenderer: Parameters<typeof makeDimensionChunkContext>[0],
  dimension: Parameters<typeof makeDimensionChunkContext>[1],
  world: Parameters<typeof makeDimensionChunkContext>[2],
  failBoot: HostBootFailure,
  observeUploads: boolean,
  levelOfDetail: HostLevelOfDetail,
): { readonly dimensionContexts: Map<SessionState['dimension'], DimensionChunkContext>; readonly initialChunkContext: DimensionChunkContext } | undefined => {
  const result = Effect.runSyncExit(makeDimensionChunkContext(worldRenderer, dimension, world, observeUploads, levelOfDetail))
  if (Exit.isFailure(result)) {
    failBoot('chunk renderer attachment failed', Cause.squash(result.cause))
    return undefined
  }
  const dimensionContexts = new Map<SessionState['dimension'], DimensionChunkContext>()
  dimensionContexts.set(dimension, result.value)
  return { dimensionContexts, initialChunkContext: result.value }
}

export const decodeHostDimensionIds = async (
  failBoot: HostBootFailure,
): Promise<Record<SessionState['dimension'], typeof DimensionIdSchema.Type> | undefined> => {
  const result = await Effect.runPromiseExit(Effect.all({
    overworld: Schema.decodeEffect(DimensionIdSchema)('overworld'),
    nether: Schema.decodeEffect(DimensionIdSchema)('nether'),
    end: Schema.decodeEffect(DimensionIdSchema)('end'),
  }))
  if (Exit.isFailure(result)) {
    failBoot('dimension id decoding failed', Cause.squash(result.cause))
    return undefined
  }
  return result.value
}

export const streamInitialHostChunks = async (
  stream: () => Effect.Effect<{ readonly done: number; readonly total: number }, unknown>,
  failBoot: HostBootFailure,
  progress: (done: number, total: number) => void,
  yieldFrame: () => Promise<void>,
): Promise<boolean> => {
  let previous = -1
  while (true) {
    const result = await Effect.runPromiseExit(stream())
    if (Exit.isFailure(result)) {
      failBoot('initial chunk streaming failed', Cause.squash(result.cause))
      return false
    }
    const { done, total } = result.value
    if (done < total && done <= previous) {
      failBoot('initial chunk streaming failed', new Error('Initial streaming made no progress'))
      return false
    }
    progress(done, total)
    if (done >= total) return true
    previous = done
    await yieldFrame()
  }
}

type Dimension = SessionState['dimension']
type HostDimensionContext = {
  readonly getCurrent: () => DimensionChunkContext
  readonly setCurrent: (context: DimensionChunkContext) => void
  readonly getOrCreate: (dimension: Dimension) => DimensionChunkContext
  readonly retainResidents: (context: DimensionChunkContext) => Effect.Effect<unknown>
  readonly worldRenderer: Parameters<typeof showDimensionChunks>[0]
  readonly markRedstoneDirty: () => void
}

export const alignHostDimension = (context: HostDimensionContext, dimension: Dimension): boolean => {
  if (context.getCurrent().dimension === dimension) return false
  Effect.runSync(context.retainResidents(context.getCurrent()))
  // The entities owner holds every dimension and the entities view shows the
  // player's current one, so no roster is swapped here.
  const current = context.getOrCreate(dimension)
  context.setCurrent(current)
  Effect.runSync(showDimensionChunks(context.worldRenderer, current))
  context.markRedstoneDirty()
  return true
}

export const createDimensionChunkContextResolver = (
  dimensionContexts: Map<Dimension, DimensionChunkContext>,
  worldRenderer: Parameters<typeof makeDimensionChunkContext>[0],
  activeSeed: number,
  chunkSourceFor: (dimension: Dimension) => ChunkSource,
  observeUploads: boolean,
  levelOfDetail: HostLevelOfDetail,
): ((dimension: Dimension) => DimensionChunkContext) => {
  return (dimension) => {
    const existing = dimensionContexts.get(dimension)
    if (existing !== undefined) return existing
    const dimensionWorld = Effect.runSync(
      makeGeneratedWorld<MobBehaviour>({
        seed: activeSeed,
        chunkSource: chunkSourceFor(dimension),
        chunkCapacity: MAX_STREAM_CHUNK_CAPACITY,
        dimension,
        spawnX: 0.5,
        spawnZ: 0.5,
      }),
    )
    const created = Effect.runSync(makeDimensionChunkContext(worldRenderer, dimension, dimensionWorld, observeUploads, levelOfDetail))
    dimensionContexts.set(dimension, created)
    return created
  }
}

export const isHostChunkLoaded = (
  context: DimensionChunkContext,
  position: Position,
): Result.Result<boolean, CoordinateConversionFailure> => Result.map(
  blockPositionOfPosition(position),
  (cell) => context.streamLoaded.has(chunkKeyOf(chunkCoordOfBlock(cell))),
)

export const incrementHostChunkCount = (state: MutableState<number>): void => {
  state.set(state.get() + 1)
}

// Gameplay stages keep one stable service reference while every operation is
// dispatched to the currently active dimension's backing store.
export const createActiveChunkStore = <T extends DimensionChunkContext['chunkStore']>(
  initial: T,
  getCurrent: () => DimensionChunkContext,
): T => new Proxy(initial, {
  get: (_target, property) => Reflect.get(getCurrent().chunkStore, property),
})


export const readHostBlockAt = (
  store: DimensionChunkContext['chunkStore'],
  position: BlockPosition,
): Effect.Effect<BlockReading> => Effect.map(store.getBlock(position), (reading) =>
  reading._tag === 'Block'
    ? { _tag: 'Block', block: reading.block }
    : { _tag: 'Unavailable' })
