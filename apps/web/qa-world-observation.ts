/**
 * Reads the blocks and biomes of the chunks the host has loaded around a
 * position. It never calls the generator, so what a spec sees is evidence about
 * the world the host actually wired up.
 */
import { BlockId, ChunkAxis, LocalAxis, blockTypeOfId, chunkCoord } from '@nerima-games/mc-kernel'
import {
  CHUNK_HEIGHT,
  CHUNK_SIZE_XZ,
  biomeAt,
  blockIndex,
  type ChunkStoreApi,
  type ReadonlyChunk,
} from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'

// Radius 1 is the smallest stream radius the host configures, so these chunks are always wanted.
const OBSERVED_RADIUS_CHUNKS = 1

export type ObservedColumn = {
  readonly x: number
  readonly z: number
  readonly biome: string
  /** Block names with run lengths from y = 0 up to the highest non-air block. */
  readonly runs: ReadonlyArray<readonly [block: string, height: number]>
}

export type ChunkObservation = {
  readonly chunks: number
  readonly columns: ReadonlyArray<ObservedColumn>
}

const columnRuns = (chunk: ReadonlyChunk, lx: number, lz: number): ObservedColumn['runs'] => {
  let top = CHUNK_HEIGHT - 1
  while (top >= 0 && chunk.blocks[blockIndex(lx, top, lz)] === 0) top -= 1
  const ids: Array<[id: number, height: number]> = []
  for (let y = 0; y <= top; y += 1) {
    const id = chunk.blocks[blockIndex(lx, y, lz)]!
    const run = ids.at(-1)
    if (run?.[0] === id) run[1] += 1
    else ids.push([id, 1])
  }
  return ids.map(([id, height]) => [Result.getOrThrow(blockTypeOfId(BlockId(id)))!, height])
}

export const observeLoadedChunks = (
  store: ChunkStoreApi,
  center: { readonly x: number; readonly z: number },
): Effect.Effect<ChunkObservation> => Effect.gen(function* () {
  const centerX = Math.floor(center.x / CHUNK_SIZE_XZ)
  const centerZ = Math.floor(center.z / CHUNK_SIZE_XZ)
  const columns: ObservedColumn[] = []
  let chunks = 0
  for (let cx = centerX - OBSERVED_RADIUS_CHUNKS; cx <= centerX + OBSERVED_RADIUS_CHUNKS; cx += 1) {
    for (let cz = centerZ - OBSERVED_RADIUS_CHUNKS; cz <= centerZ + OBSERVED_RADIUS_CHUNKS; cz += 1) {
      const chunk = yield* store.peek(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
      if (chunk === undefined) continue
      chunks += 1
      for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
        for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
          columns.push({
            x: cx * CHUNK_SIZE_XZ + lx,
            z: cz * CHUNK_SIZE_XZ + lz,
            biome: biomeAt(chunk, LocalAxis(lx), LocalAxis(lz)),
            runs: columnRuns(chunk, lx, lz),
          })
        }
      }
    }
  }
  return { chunks, columns }
})
