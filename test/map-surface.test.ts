import { BlockAxis, blockIdOf, chunkCoordOfBlock, blockPosition } from '@nerima-games/mc-kernel'
import { MAP_BASE_COLORS, MapPixelSchema } from '@nerima-games/mc-render'
import { blockIndex, generatedChunkSource, NoiseSeed, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { makeMapSurface, mapColorForBlock } from '../apps/web/map-surface'

describe('map surface', () => {
  it.each([
    ['grass_block', 1], ['dirt', 10], ['stone', 11], ['sand', 2], ['water', 12],
    ['oak_leaves', 7], ['snow', 8], ['oak_log', 13], ['iron_ore', 11],
  ] as const)('maps %s to palette base %i', (name, base) => {
    const pixel = mapColorForBlock(Option.getOrThrow(blockIdOf(name)))
    expect(pixel).toBe(base * 4 + 1)
    expect(MAP_BASE_COLORS[base]).not.toBeNull()
    expect(Result.isSuccess(Schema.decodeUnknownResult(MapPixelSchema)(pixel))).toBe(true)
  })

  it('skips transparent blocks and retains water and leaves', async () => {
    const position = blockPosition(BlockAxis(-1), BlockAxis(0), BlockAxis(-1))
    const chunk = await Effect.runPromise(generatedChunkSource(NoiseSeed(1))(chunkCoordOfBlock(position)))
    chunk.blocks.fill(0)
    for (const [y, name] of [[1, 'stone'], [2, 'water'], [3, 'oak_leaves'], [4, 'glass'], [5, 'torch']] as const) {
      chunk.blocks[blockIndex(15, y, 15)] = Option.getOrThrow(blockIdOf(name))
    }
    const stores = { forDimension: () => ({ peek: () => Effect.succeed(chunk) }) } as unknown as ChunkStoreRegistryApi
    const surface = makeMapSurface(stores)
    expect(await Effect.runPromise(surface.readColumn('overworld', position.x, position.z))).toEqual({
      kind: 'surface', y: 3, block: Option.getOrThrow(blockIdOf('oak_leaves')),
    })
    chunk.blocks[blockIndex(15, 3, 15)] = 0
    const water = await Effect.runPromise(surface.readColumn('overworld', position.x, position.z))
    expect(water).toEqual({ kind: 'surface', y: 2, block: Option.getOrThrow(blockIdOf('water')) })
    if (water.kind === 'surface') expect(mapColorForBlock(water.block)).toBe(12 * 4 + 1)
    const missing = { forDimension: () => ({ peek: () => Effect.succeed(undefined) }) } as unknown as ChunkStoreRegistryApi
    expect(await Effect.runPromise(makeMapSurface(missing).readColumn('overworld', position.x, position.z))).toEqual({ kind: 'unloaded' })
  })

  it('uses stone for an unlisted solid block', () => {
    expect(mapColorForBlock(Option.getOrThrow(blockIdOf('obsidian')))).toBe(45)
  })
})
