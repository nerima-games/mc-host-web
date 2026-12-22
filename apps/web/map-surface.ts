import { BlockAxis, BlockId, blockPosition, blockTypeOfId, chunkCoordOfBlock, localCoordOfBlock } from '@nerima-games/mc-kernel'
import type { MapColorPort, MapSurfacePort } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, getBlockAt, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'

const BASE_COLORS: Readonly<Record<string, number | null>> = {
  air: null, cave_air: null, void_air: null, glass: null, glass_pane: null,
  torch: null, wall_torch: null, redstone_torch: null, redstone_wall_torch: null,
  grass_block: 1, grass: null, tall_grass: null, fern: null, large_fern: null,
  sand: 2, sandstone: 2, smooth_sandstone: 2, sand_gravel: 2,
  cobweb: null, sapling: null, dandelion: null, poppy: null, brown_mushroom: null,
  red_mushroom: null, sugar_cane: null, lily_pad: null, kelp: null, seagrass: null,
  rail: null, powered_rail: null, redstone_wire: null, fire: null,
  dirt: 10, coarse_dirt: 10, rooted_dirt: 10, farmland: 10,
  stone: 11, cobblestone: 11, gravel: 11, bedrock: 11,
  water: 12, oak_planks: 13, spruce_planks: 13, birch_planks: 13,
  snow: 8, snow_block: 8, ice: 5, packed_ice: 5,
}

export const mapColorForBlock: MapColorPort = (block) => {
  const type = Result.getOrThrow(blockTypeOfId(block))
  if (type === undefined) return 11 * 4 + 1
  const base = BASE_COLORS[type]
  if (base === null) return null
  if (base !== undefined) return base * 4 + 1
  if (type.endsWith('_leaves')) return 7 * 4 + 1
  if (type.endsWith('_stained_glass') || type.endsWith('_stained_glass_pane') || type.endsWith('_torch')) return null
  if (type.endsWith('_log') || type.endsWith('_wood') || type.endsWith('_planks')) return 13 * 4 + 1
  return 11 * 4 + 1
}

export const makeMapSurface = (stores: ChunkStoreRegistryApi): MapSurfacePort => ({
  readColumn: (dimension, x, z) => Effect.gen(function* () {
    const position = blockPosition(x, BlockAxis(0), z)
    const chunk = yield* stores.forDimension(dimension).peek(chunkCoordOfBlock(position))
    if (chunk === undefined) return { kind: 'unloaded' } as const
    const local = localCoordOfBlock(position)
    for (let y = CHUNK_HEIGHT - 1; y >= 0; y -= 1) {
      const block = BlockId(getBlockAt(chunk, local.lx, BlockAxis(y), local.lz))
      if (mapColorForBlock(block) !== null) return { kind: 'surface', y: BlockAxis(y), block } as const
    }
    return { kind: 'empty' } as const
  }),
})
