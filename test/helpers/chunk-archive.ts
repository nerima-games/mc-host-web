import { createChunkArchive, type ChunkArchive } from '../../apps/web/chunk-archive'
import type { DimensionChunk } from '../../apps/web/session-persistence'

/** An archive as opening a world leaves it: these chunks, all already saved. */
export const savedArchive = (...saved: ReadonlyArray<DimensionChunk>): ChunkArchive => {
  const archive = createChunkArchive()
  for (const { dimension, chunk } of saved) archive.putSaved(dimension, chunk)
  return archive
}
