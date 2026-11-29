import type { MutableState } from '../tick/h5a-context'
import { blockPositionOfPosition, chunkCoordOfBlock } from '@nerima-games/mc-kernel'
import { chunkKeyOf } from '@nerima-games/mc-render'
import type { PlayerSessionRuntimeContext } from '../player-session-runtime'
import type { ChunkSource } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'
import { showDimensionChunks, type DimensionChunkContext } from '../chunk-streaming'
import { makeDimensionChunkContext } from './host-render'
import type { SessionState } from '../session-persistence'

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
): ((dimension: Dimension) => DimensionChunkContext) => {
  return (dimension) => {
    const existing = dimensionContexts.get(dimension)
    if (existing !== undefined) return existing
    const dimensionWorld = Effect.runSync(
      makeGeneratedWorld<MobBehaviour>({
        seed: activeSeed,
        chunkSource: chunkSourceFor(dimension),
        dimension,
      }),
    )
    const created = Effect.runSync(makeDimensionChunkContext(worldRenderer, dimension, dimensionWorld))
    dimensionContexts.set(dimension, created)
    return created
  }
}

export const isHostChunkLoaded = (
  context: DimensionChunkContext,
  position: Parameters<PlayerSessionRuntimeContext['isCurrentChunkLoaded']>[0],
): ReturnType<PlayerSessionRuntimeContext['isCurrentChunkLoaded']> => Result.map(
  blockPositionOfPosition(position),
  (cell) => context.streamLoaded.has(chunkKeyOf(chunkCoordOfBlock(cell))),
)

export const incrementHostChunkCount = (state: MutableState<number>): void => {
  state.set(state.get() + 1)
}
