import { BlockAxis, blockPosition } from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect } from 'effect'

const TERRAIN_COLUMNS = [[0, 0], [8, 8], [3, 12], [-5, 7], [3, 3]] as const
const TERRAIN_SCAN_TOP = 120

export type TerrainObservation = {
  readonly seed: number
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number; readonly top: number; readonly block: number }>
}

/** The highest non-air block of each fixed column, scanned down from the scan top. */
export const observeHostTerrain = (
  store: ChunkStoreApi,
  seed: number,
): TerrainObservation => ({
  seed,
  columns: TERRAIN_COLUMNS.map(([x, z]) => {
    for (let y = TERRAIN_SCAN_TOP; y >= 0; y -= 1) {
      const reading = Effect.runSync(store.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
      if (reading._tag === 'Block' && reading.block !== 0) return { x, z, top: y, block: reading.block }
    }
    return { x, z, top: -1, block: 0 }
  }),
})
