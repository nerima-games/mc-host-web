import { Effect, Result } from 'effect'
import {
  chunkCoordOfBlock,
  defaultBlockState,
  encodeBlockState,
  localCoordOfBlock,
  type BlockId,
  type BlockPosition,
} from '@nerima-games/mc-kernel'
import {
  blockIndex,
  isWorldY,
  type BlockStateCodecFailure,
  type Chunk,
  type ChunkSource,
  type Dimension,
} from '@nerima-games/mc-worldgen'

import { coordKey } from './chunk-archive'

type ServerBlock = {
  readonly block: BlockId
  readonly state: number
}

/**
 * The blocks a multiplayer server reported, kept for this page's lifetime. A
 * chunk store drops a write to a chunk that is not loaded, so every load lays
 * these over the saved or generated chunk. They outlive the load because a
 * chunk can be unloaded without being archived.
 */
export type ServerBlockOverlay = {
  /** Remember the latest block of one cell, in its default state as `setBlock` writes it. */
  readonly record: (
    dimension: Dimension,
    cell: BlockPosition,
    block: BlockId,
  ) => Result.Result<void, BlockStateCodecFailure>
  /** `source` with the remembered blocks of `dimension` laid over copies of its chunks. */
  readonly over: (dimension: Dimension, source: ChunkSource) => ChunkSource
}

const overlaid = (chunk: Chunk, cells: ReadonlyMap<number, ServerBlock>): Chunk => {
  const blocks = chunk.blocks.slice()
  const blockStates = chunk.blockStates?.slice()
  for (const [index, { block, state }] of cells) {
    blocks[index] = block
    // A chunk without states gets the default state of every block when it loads.
    if (blockStates !== undefined) blockStates[index] = state
  }
  return { ...chunk, blocks, ...(blockStates === undefined ? {} : { blockStates }) }
}

export const createServerBlockOverlay = (): ServerBlockOverlay => {
  const chunks = new Map<string, Map<number, ServerBlock>>()
  return {
    record: (dimension, cell, block) => {
      if (!isWorldY(cell.y)) return Result.succeed(undefined)
      return Result.map(
        Result.flatMap(defaultBlockState(block), (values) => encodeBlockState(block, values)),
        (state) => {
          const key = coordKey(dimension, chunkCoordOfBlock(cell))
          const cells = chunks.get(key) ?? new Map<number, ServerBlock>()
          const { lx, ly, lz } = localCoordOfBlock(cell)
          cells.set(blockIndex(lx, ly, lz), { block, state })
          chunks.set(key, cells)
        },
      )
    },
    over: (dimension, source) => (coord) => Effect.map(source(coord), (chunk) => {
      const cells = chunks.get(coordKey(dimension, coord))
      return cells === undefined ? chunk : overlaid(chunk, cells)
    }),
  }
}
