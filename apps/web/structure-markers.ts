import { BlockAxis, blockPosition, type BlockPosition, type ChunkCoord } from '@nerima-games/mc-kernel'
import {
  rollStructureLootSlots,
  structureLootName,
  structureLootSeed,
  type ContainerSlot,
  type InventoryServiceApi,
} from '@nerima-games/mc-sim'
import type { ChunkStoreApi, ChunkStoreError, Dimension } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'

type ContainerInventory = Pick<InventoryServiceApi, 'createContainerAt' | 'containerStorageSnapshot' | 'restoreContainerStorage'>

type ContainerFillFailure = Effect.Error<ReturnType<InventoryServiceApi['restoreContainerStorage']>>

/** Creates a chest holding `slots`. A container already at the position is left as it is. */
export const fillNewContainer = (
  inventory: ContainerInventory,
  dimension: Dimension,
  position: BlockPosition,
  slots: ReadonlyArray<ContainerSlot>,
): Effect.Effect<void, ContainerFillFailure> =>
  // An interrupt between the two writes would leave an empty chest that is never filled.
  Effect.uninterruptible(Effect.gen(function* () {
    const created = yield* inventory.createContainerAt(dimension, position, 'chest')
    if (created._tag !== 'Created') return
    const snapshot = yield* inventory.containerStorageSnapshot
    yield* inventory.restoreContainerStorage({
      ...snapshot,
      containers: snapshot.containers.map((container) => container.id === created.container.id
        ? { ...container, slots }
        : container),
    })
  }))

// `ChunkStoreApi.load` is typed without the generation markers its chunks carry, so they are read by decoding.
const MarkedChunkSchema = Schema.Struct({
  naturalStructureMarkers: Schema.Array(Schema.Struct({
    kind: Schema.String,
    structureKind: Schema.String,
    structureId: Schema.String,
    x: Schema.Int,
    y: Schema.Int,
    z: Schema.Int,
    lootTable: Schema.optional(Schema.String),
  })),
})

type MarkedChunk = {
  readonly naturalStructureMarkers: ReadonlyArray<{
    readonly kind: string
    readonly structureKind: string
    readonly structureId: string
    readonly x: number
    readonly y: number
    readonly z: number
    readonly lootTable?: string | undefined
  }>
}

export const decodeMarkedChunk: (chunk: unknown) => Effect.Effect<MarkedChunk, Schema.SchemaError> =
  Schema.decodeUnknownEffect(MarkedChunkSchema)

export type StructureChunkLoadFailure = ChunkStoreError | Schema.SchemaError | ContainerFillFailure

export type StructureChunkLoader = (
  context: {
    readonly dimension: Dimension
    readonly chunkStore: Pick<ChunkStoreApi, 'load'>
  },
  coord: ChunkCoord,
) => Effect.Effect<void, StructureChunkLoadFailure>

// `initializeBonusChest` fills this one, and only in a world created with it.
const BONUS_CHEST_LOOT = 'bonus-chest'

/**
 * Loads a chunk, and fills its structure chests when the chunk is new to this
 * world. A saved chunk was filled when it was generated, so it is left alone.
 */
export const makeStructureChunkLoader = (dependencies: {
  readonly inventory: ContainerInventory
  readonly hasSavedChunk: (dimension: Dimension, coord: ChunkCoord) => boolean
  readonly isMultiplayer: () => boolean
  readonly markSessionDirty: () => void
}): StructureChunkLoader => (context, coord) =>
  Effect.gen(function* () {
    const { dimension } = context
    if (dependencies.isMultiplayer() || dependencies.hasSavedChunk(dimension, coord)) {
      yield* context.chunkStore.load(coord)
      return
    }
    // Before the load: a save that already took the session state must retake
    // it, or it could publish this chunk without the chest contents.
    dependencies.markSessionDirty()
    const { naturalStructureMarkers } = yield* decodeMarkedChunk(yield* context.chunkStore.load(coord))
    for (const marker of naturalStructureMarkers) {
      if (marker.kind !== 'loot-chest' || marker.lootTable === BONUS_CHEST_LOOT) continue
      const name = yield* Effect.fromResult(structureLootName(marker.lootTable))
      const seed = yield* Effect.fromResult(structureLootSeed(
        `${marker.structureId}:${String(marker.x)}:${String(marker.y)}:${String(marker.z)}`,
      ))
      yield* fillNewContainer(
        dependencies.inventory,
        dimension,
        blockPosition(BlockAxis(marker.x), BlockAxis(marker.y), BlockAxis(marker.z)),
        rollStructureLootSlots(name, seed),
      )
    }
  })
