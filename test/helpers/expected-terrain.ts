import { BlockAxis, ChunkAxis, blockPosition, chunkCoord } from '@nerima-games/mc-kernel'
import { ChunkCapacity, NoiseSeed, generatedChunkSource, makeChunkStore } from '@nerima-games/mc-worldgen'
import { Effect } from 'effect'
import type { TerrainObservation } from '../../apps/web/entrypoints/host-qa-terrain'

export type { TerrainObservation }

export const expectedTerrain = async (seed: number, columns: TerrainObservation['columns']): Promise<TerrainObservation['columns']> => {
  const store = await Effect.runPromise(makeChunkStore(generatedChunkSource(NoiseSeed(seed)), ChunkCapacity(4)))
  const expected: Array<TerrainObservation['columns'][number]> = []
  for (const { x, z } of columns) {
    await Effect.runPromise(store.load(chunkCoord(ChunkAxis(Math.floor(x / 16)), ChunkAxis(Math.floor(z / 16)))))
    let found = { x, z, top: -1, block: 0 }
    for (let y = 120; y >= 0; y -= 1) {
      const reading = await Effect.runPromise(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
      if (reading._tag === 'Block' && reading.block !== 0) {
        found = { x, z, top: y, block: reading.block }
        break
      }
    }
    expected.push(found)
  }
  return expected
}
