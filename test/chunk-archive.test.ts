import { describe, expect, it } from 'vitest'
import { Effect, Option } from 'effect'
import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import {
  CHUNK_SIZE_XZ,
  CHUNK_VOLUME,
  ChunkCapacity,
  chunkSnapshotOf,
  generatedChunkSource,
  generatedDimensionChunkSource,
  makeChunkStore,
  NoiseSeed,
  type ChunkSource,
  type ChunkWithBlockStates,
} from '@nerima-games/mc-worldgen'

import { createChunkArchive, restoreArchivedChunk, viewArchivedChunk } from '../apps/web/chunk-archive'

const COORD = chunkCoord(ChunkAxis(2), ChunkAxis(-3))
const SEED = NoiseSeed(12_345)
const STONE = Option.getOrThrow(blockIdOf('stone'))
const OBSIDIAN = Option.getOrThrow(blockIdOf('obsidian'))

const storeOf = (source: ChunkSource) => Effect.runPromise(makeChunkStore(source, ChunkCapacity(4)))

const loaded = async (source: ChunkSource) => {
  const store = await storeOf(source)
  await Effect.runPromise(store.load(COORD))
  const peek = async () => {
    const chunk = await Effect.runPromise(store.peek(COORD))
    if (chunk === undefined) throw new Error('chunk is not resident')
    return chunk
  }
  const snapshot = async () => {
    const chunk = await Effect.runPromise(store.snapshot(COORD))
    if (chunk === undefined) throw new Error('chunk is not resident')
    return chunk
  }
  const place = (block: typeof STONE) => Effect.runPromise(store.setBlock(blockPosition(
    BlockAxis(COORD.cx * CHUNK_SIZE_XZ + 1),
    BlockAxis(200),
    BlockAxis(COORD.cz * CHUNK_SIZE_XZ + 1),
  ), block))
  return { peek, snapshot, place }
}

const uniqueChunk = (): ChunkWithBlockStates => ({
  coord: COORD,
  blocks: Uint16Array.from({ length: CHUNK_VOLUME }, (_, index) => index),
  blockStates: Uint32Array.from({ length: CHUNK_VOLUME }, (_, index) => CHUNK_VOLUME - index),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, (_, index) => index % 2 === 0 ? 'plains' : 'desert'),
})

describe('chunk archive', () => {
  it.each(['overworld', 'nether', 'end'] as const)('restores a generated %s chunk unchanged', async (dimension) => {
    const source = dimension === 'overworld' ? generatedChunkSource(SEED) : generatedDimensionChunkSource(SEED, dimension)
    const original = await (await loaded(source)).snapshot()
    const archive = createChunkArchive()
    archive.put(dimension, original)

    expect(archive.restore(dimension, COORD)).toEqual(original)
  })

  it('restores a chunk in which every block differs, into new buffers each time', () => {
    const original = uniqueChunk()
    const archive = createChunkArchive()
    archive.put('overworld', original)

    const first = archive.restore('overworld', COORD)
    expect(first).toEqual(original)
    first?.blocks.fill(0)
    first?.blockStates.fill(0)
    expect(archive.restore('overworld', COORD)).toEqual(original)
  })

  it('views an archived chunk without holding its buffers', () => {
    const original = uniqueChunk()
    const archive = createChunkArchive()
    archive.put('overworld', original)
    const view = viewArchivedChunk(archive.capture()[0]!.archived)

    expect(view).toEqual(original)
    expect(view.blocks).not.toBe(view.blocks)
  })

  it('keeps the generator metadata a saved chunk record holds', () => {
    const metadata = {
      endFeatureIds: ['end-spike'],
      endFeatureMarkers: [{ kind: 'crystal', x: 1, y: 2, z: 3 }],
      naturalStructureIds: ['village'],
      naturalStructureMarkers: [{ kind: 'chest', x: 4, y: 5, z: 6 }],
    }
    const original = { ...uniqueChunk(), ...metadata } as unknown as ChunkWithBlockStates
    const archive = createChunkArchive()
    archive.putSaved('end', original)

    expect(archive.restore('end', COORD)).toEqual(original)
    expect(viewArchivedChunk(archive.capture()[0]!.archived)).toEqual(original)

    archive.put('end', { ...original, naturalStructureIds: [] })
    expect(archive.capture()[0]!.unsaved).toBe(true)
  })

  it('keeps one chunk per dimension and coordinate', () => {
    const archive = createChunkArchive()
    archive.put('overworld', uniqueChunk())
    archive.put('overworld', uniqueChunk())
    archive.put('nether', uniqueChunk())

    expect(archive.capture().map(({ archived }) => archived.dimension)).toEqual(['overworld', 'nether'])
    expect(archive.restore('end', COORD)).toBeUndefined()
  })

  it('advances a generation only when the content changes', () => {
    const archive = createChunkArchive()
    const original = uniqueChunk()
    archive.putSaved('overworld', original)
    archive.put('overworld', original)
    archive.put('overworld', chunkSnapshotOf(original))
    const [unchanged] = archive.capture()

    const changes: ReadonlyArray<(chunk: ChunkWithBlockStates) => ChunkWithBlockStates> = [
      (chunk) => ({ ...chunk, blocks: chunk.blocks.map((block, index) => index === CHUNK_VOLUME - 1 ? 0 : block) }),
      (chunk) => ({ ...chunk, blockStates: chunk.blockStates.map((state, index) => index === 0 ? 0 : state) }),
      (chunk) => ({ ...chunk, biomes: chunk.biomes.map((biome, index) => index === 0 ? 'desert' : biome) }),
    ]
    const generations = changes.reduce<{ chunk: ChunkWithBlockStates; seen: Array<number> }>(({ chunk, seen }, change) => {
      const next = change(chunk)
      archive.put('overworld', next)
      return { chunk: next, seen: [...seen, archive.capture()[0]?.generation ?? 0] }
    }, { chunk: original, seen: [] }).seen

    expect(unchanged).toMatchObject({ generation: 1, unsaved: false })
    expect(generations).toEqual([2, 3, 4])
  })

  it('sees a block placed after a resident was archived', async () => {
    const { peek, snapshot, place } = await loaded(generatedChunkSource(SEED))
    const before = await peek()
    const copy = structuredClone(before)
    const archive = createChunkArchive()
    archive.putSaved('overworld', before)

    await place(STONE)
    const after = await peek()
    archive.put('overworld', after)

    expect(after).not.toBe(before)
    expect(before).toEqual(copy)
    expect(archive.capture()[0]).toMatchObject({ generation: 2, unsaved: true })
    expect(archive.restore('overworld', COORD)).toEqual(await snapshot())
  })

  it('leaves a chunk changed during a save unsaved, and keeps what the save captured', async () => {
    const { peek, snapshot, place } = await loaded(generatedChunkSource(SEED))
    const archive = createChunkArchive()
    await place(STONE)
    const captured = await snapshot()
    archive.put('overworld', captured)
    const save = archive.capture()

    await place(OBSIDIAN)
    archive.put('overworld', await peek())
    archive.markSaved(save)

    expect(save.map(({ archived }) => restoreArchivedChunk(archived))).toEqual([captured])
    expect(archive.capture()[0]).toMatchObject({ unsaved: true })

    archive.markSaved(archive.capture())
    expect(archive.capture()[0]).toMatchObject({ unsaved: false })
  })
})
