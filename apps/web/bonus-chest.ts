import { BlockAxis, blockIdOf, blockPosition, chunkCoordOfBlock } from '@nerima-games/mc-kernel'
import { bonusChestStructureId, rollBonusChestSlots, type InventoryServiceApi } from '@nerima-games/mc-sim'
import { applyNaturalStructurePlansToChunk, blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, DEFAULT_TERRAIN_LEVELS, generateChunk, NoiseSeed, planBonusChestForSpawn, terrainColumnAt, type ChunkSource, type SpawnAnchoredPlan } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'

export const bonusChestPlan = (seed: number, spawn: { readonly x: BlockAxis; readonly z: BlockAxis }): Option.Option<SpawnAnchoredPlan> => {
  const noiseSeed = NoiseSeed(seed)
  const chunks = new Map<string, Result.Result.Success<ReturnType<typeof generateChunk>>>()
  const water = Option.getOrThrow(blockIdOf('water'))
  const lava = Option.getOrThrow(blockIdOf('lava'))
  return planBonusChestForSpawn(noiseSeed, spawn, (x, z) => {
    const coord = chunkCoordOfBlock(blockPosition(x, BlockAxis(0), z))
    const key = `${String(coord.cx)},${String(coord.cz)}`
    let chunk = chunks.get(key)
    if (chunk === undefined) {
      chunk = Result.getOrThrow(generateChunk(noiseSeed, coord))
      chunks.set(key, chunk)
    }
    const localX = x - coord.cx * CHUNK_SIZE_XZ
    const localZ = z - coord.cz * CHUNK_SIZE_XZ
    let y = CHUNK_HEIGHT - 1
    while (y > 0) {
      const block = chunk.blocks[blockIndex(localX, y, localZ)]
      if (block !== 0 && block !== water && block !== lava) break
      y -= 1
    }
    return {
      ...terrainColumnAt(noiseSeed, x, z),
      surfaceY: BlockAxis(y),
      seaLevel: BlockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel),
    }
  })
}

export const bonusChestChunkSource = (seed: number, plan: SpawnAnchoredPlan): ChunkSource => (coord) =>
  Effect.map(Effect.fromResult(generateChunk(NoiseSeed(seed), coord)), (chunk) => {
    const placed = applyNaturalStructurePlansToChunk(chunk, [plan])
    return {
      ...placed,
      naturalStructureIds: [...chunk.naturalStructureIds, ...placed.naturalStructureIds],
      naturalStructureMarkers: [...chunk.naturalStructureMarkers, ...placed.naturalStructureMarkers],
    }
  })

export const initializeBonusChest = (inventory: Pick<InventoryServiceApi, 'createContainerAt' | 'containerStorageSnapshot' | 'restoreContainerStorage'>, plan: SpawnAnchoredPlan): Effect.Effect<void, Schema.SchemaError | Effect.Error<ReturnType<InventoryServiceApi['restoreContainerStorage']>>> => Effect.gen(function* () {
  const structureId = yield* Effect.fromResult(bonusChestStructureId(plan.id))
  const position = blockPosition(plan.origin.x, plan.origin.y, plan.origin.z)
  const created = yield* inventory.createContainerAt('overworld', position, 'chest')
  if (created._tag !== 'Created') return
  const snapshot = yield* inventory.containerStorageSnapshot
  yield* inventory.restoreContainerStorage({
    ...snapshot,
    containers: snapshot.containers.map((container) => container.id === created.container.id
      ? { ...container, slots: rollBonusChestSlots(structureId) }
      : container),
  })
})
