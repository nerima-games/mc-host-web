import type { ChunkCoord } from '@nerima-games/mc-kernel'
import type { ChunkWithBlockStates, Dimension, ReadonlyChunkWithBlockStates } from '@nerima-games/mc-worldgen'

/** Maximal runs, so two sequences are equal exactly when their runs are. */
type Runs<Value> = {
  readonly values: Value
  readonly lengths: Uint32Array
}

type Biome = ChunkWithBlockStates['biomes'][number]

/** Every other field of a chunk, such as the generator's structure markers; replaced, never written into. */
type ChunkMetadata = Omit<ChunkWithBlockStates, 'coord' | 'blocks' | 'blockStates' | 'biomes'>

/** A chunk in its compressed form. Never mutated, so a save can hold on to it. */
export type ArchivedChunk = {
  readonly dimension: Dimension
  readonly coord: ChunkCoord
  readonly metadata: ChunkMetadata
  readonly blocks: Runs<Uint16Array>
  readonly blockStates: Runs<Uint32Array>
  readonly biomes: Runs<ReadonlyArray<Biome>>
}

export type ChunkArchiveEntry = {
  readonly archived: ArchivedChunk
  readonly generation: number
  /** The content changed after the last successful save of this coordinate. */
  readonly unsaved: boolean
  readonly generated: boolean
}

export type ChunkArchive = {
  readonly noteGenerated: (dimension: Dimension, chunk: ReadonlyChunkWithBlockStates) => void
  /**
   * Keep the latest content of one coordinate. A chunk object passed before is
   * assumed unchanged: callers must replace a published chunk, not write into it.
   */
  readonly put: (dimension: Dimension, chunk: ReadonlyChunkWithBlockStates) => void
  /** `put` for a chunk that storage already holds. */
  readonly putSaved: (dimension: Dimension, chunk: ReadonlyChunkWithBlockStates) => void
  /** Whether the coordinate is held, without expanding its content. */
  readonly has: (dimension: Dimension, coord: ChunkCoord) => boolean
  readonly restore: (dimension: Dimension, coord: ChunkCoord) => ChunkWithBlockStates | undefined
  readonly capture: () => ReadonlyArray<ChunkArchiveEntry>
  /** Record that a save published `captured`; later changes stay unsaved. */
  readonly markSaved: (captured: ReadonlyArray<ChunkArchiveEntry>) => void
}

const runsOf = <Value>(source: ArrayLike<Value>): Runs<Array<Value>> => {
  const values: Array<Value> = []
  const lengths: Array<number> = []
  let start = 0
  for (let index = 1; index <= source.length; index += 1) {
    if (index < source.length && source[index] === source[start]) continue
    const value = source[start]
    if (value === undefined) throw new Error('Missing chunk run value')
    values.push(value)
    lengths.push(index - start)
    start = index
  }
  return { values, lengths: Uint32Array.from(lengths) }
}

const expandRuns = <Value, Target extends { fill: (value: Value, start: number, end: number) => unknown }>(
  { values, lengths }: Runs<ArrayLike<Value>>,
  allocate: (length: number) => Target,
): Target => {
  const target = allocate(lengths.reduce((total, length) => total + length, 0))
  let start = 0
  lengths.forEach((length, run) => {
    const value = values[run]
    if (value === undefined) throw new Error('Missing archived chunk run value')
    target.fill(value, start, start + length)
    start += length
  })
  return target
}

const sameSequence = <Value>(left: ArrayLike<Value>, right: ArrayLike<Value>): boolean => {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

const sameRuns = <Value>(left: Runs<ArrayLike<Value>>, right: Runs<ArrayLike<Value>>): boolean =>
  sameSequence(left.lengths, right.lengths) && sameSequence(left.values, right.values)

const sameContent = (left: ArchivedChunk, right: ArchivedChunk): boolean =>
  sameRuns(left.blocks, right.blocks)
  && sameRuns(left.blockStates, right.blockStates)
  && sameRuns(left.biomes, right.biomes)
  && JSON.stringify(left.metadata) === JSON.stringify(right.metadata)

const archiveChunk = (dimension: Dimension, chunk: ReadonlyChunkWithBlockStates): ArchivedChunk => {
  const { coord, blocks: sourceBlocks, blockStates: sourceBlockStates, biomes, ...metadata } = chunk
  const blocks = runsOf<number>(sourceBlocks)
  const blockStates = runsOf<number>(sourceBlockStates)
  return {
    dimension,
    coord,
    metadata,
    blocks: { values: Uint16Array.from(blocks.values), lengths: blocks.lengths },
    blockStates: { values: Uint32Array.from(blockStates.values), lengths: blockStates.lengths },
    biomes: runsOf(biomes),
  }
}

/** A detached copy of the chunk; every call allocates new buffers. */
export const restoreArchivedChunk = (archived: ArchivedChunk): ChunkWithBlockStates => ({
  ...archived.metadata,
  coord: archived.coord,
  blocks: expandRuns(archived.blocks, (length) => new Uint16Array(length)),
  blockStates: expandRuns(archived.blockStates, (length) => new Uint32Array(length)),
  biomes: expandRuns(archived.biomes, (length) => new Array<Biome>(length)),
})

/**
 * The chunk without its buffers: every read of one expands it again. A save of
 * the whole archive then holds one chunk's buffers at a time.
 */
export const viewArchivedChunk = (archived: ArchivedChunk): ChunkWithBlockStates => ({
  ...archived.metadata,
  coord: archived.coord,
  get blocks() {
    return expandRuns(archived.blocks, (length) => new Uint16Array(length))
  },
  get blockStates() {
    return expandRuns(archived.blockStates, (length) => new Uint32Array(length))
  },
  get biomes() {
    return expandRuns(archived.biomes, (length) => new Array<Biome>(length))
  },
})

export const coordKey = (dimension: Dimension, { cx, cz }: ChunkCoord): string =>
  `${dimension}:${String(cx)},${String(cz)}`

type Slot = {
  readonly archived: ArchivedChunk
  readonly generation: number
  readonly savedGeneration: number
}

const UNSAVED_GENERATION = 0

export const createChunkArchive = (): ChunkArchive => {
  const slots = new Map<string, Slot>()
  const generated = new Map<string, ArchivedChunk>()
  const changedGenerated = new Set<string>()
  // Lets an unchanged resident skip compression without keeping its buffers alive.
  const encodings = new WeakMap<ReadonlyChunkWithBlockStates, ArchivedChunk>()

  /** Returns the generation that holds the content of `chunk`. */
  const store = (dimension: Dimension, chunk: ReadonlyChunkWithBlockStates): number => {
    const key = coordKey(dimension, chunk.coord)
    const slot = slots.get(key)
    if (slot !== undefined && encodings.get(chunk) === slot.archived) return slot.generation
    const next = archiveChunk(dimension, chunk)
    const original = generated.get(key)
    if (original !== undefined && !sameContent(original, next)) {
      generated.delete(key)
      changedGenerated.add(key)
    }
    if (slot !== undefined && sameContent(slot.archived, next)) {
      encodings.set(chunk, slot.archived)
      return slot.generation
    }
    const generation = (slot?.generation ?? UNSAVED_GENERATION) + 1
    slots.set(key, { archived: next, generation, savedGeneration: slot?.savedGeneration ?? UNSAVED_GENERATION })
    encodings.set(chunk, next)
    return generation
  }

  const setSaved = (dimension: Dimension, coord: ChunkCoord, generation: number): void => {
    const key = coordKey(dimension, coord)
    const slot = slots.get(key)
    if (slot !== undefined) slots.set(key, { ...slot, savedGeneration: generation })
  }

  return {
    noteGenerated: (dimension, chunk) => {
      const key = coordKey(dimension, chunk.coord)
      if (!generated.has(key) && !changedGenerated.has(key)) generated.set(key, archiveChunk(dimension, chunk))
    },
    put: (dimension, chunk) => {
      store(dimension, chunk)
    },
    putSaved: (dimension, chunk) => {
      setSaved(dimension, chunk.coord, store(dimension, chunk))
    },
    has: (dimension, coord) => slots.has(coordKey(dimension, coord)),
    restore: (dimension, coord) => {
      const slot = slots.get(coordKey(dimension, coord))
      return slot === undefined ? undefined : restoreArchivedChunk(slot.archived)
    },
    capture: () => [...slots.values()].map(({ archived, generation, savedGeneration }) => ({
      archived,
      generation,
      unsaved: generation !== savedGeneration,
      generated: generated.has(coordKey(archived.dimension, archived.coord)),
    })),
    markSaved: (captured) => {
      for (const { archived, generation } of captured) setSaved(archived.dimension, archived.coord, generation)
    },
  }
}
