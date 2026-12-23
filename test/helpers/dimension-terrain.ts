import { Effect, Option } from 'effect'
import { ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import {
  ChunkCapacity,
  generatedDimensionChunkSource,
  makeChunkStore,
  NoiseSeed,
  type ChunkWithBlockStates,
  type Dimension,
} from '@nerima-games/mc-worldgen'

/** A generated chunk as the host saves it: loaded into a chunk store, then snapshotted. */
export const savedTerrain = (
  seed: number,
  dimension: Dimension,
  cx = 0,
  cz = 0,
): Effect.Effect<ChunkWithBlockStates> =>
  Effect.gen(function* () {
    const coord = chunkCoord(ChunkAxis(cx), ChunkAxis(cz))
    const store = yield* makeChunkStore(generatedDimensionChunkSource(NoiseSeed(seed), dimension), ChunkCapacity(1))
    yield* store.load(coord)
    return Option.getOrThrow(Option.fromUndefinedOr(yield* store.snapshot(coord)))
  }).pipe(Effect.orDie)
