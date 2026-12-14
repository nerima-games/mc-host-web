import { BlockAxis, BlockId, blockPosition, capabilitiesOfBlockId, chunkCoordOfBlock } from '@nerima-games/mc-kernel'
import { bonusChestStructureId, rollBonusChestSlots, type InventoryServiceApi } from '@nerima-games/mc-sim'
import { applyNaturalStructurePlansToChunk, blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, DEFAULT_TERRAIN_LEVELS, generateChunk, NoiseSeed, planBonusChestForSpawn, terrainColumnAt, type ChunkSource, type SpawnAnchoredPlan } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'

export const surfaceYForColumn = (getBlock: (y: number) => number): BlockAxis => {
  let y = CHUNK_HEIGHT - 1
  while (y > 0) {
    if (Result.getOrThrow(capabilitiesOfBlockId(BlockId(getBlock(y)))).validSpawnSurface) break
    y -= 1
  }
  return BlockAxis(y)
}

export const bonusChestPlan = (seed: number, spawn: { readonly x: BlockAxis; readonly z: BlockAxis }): Option.Option<SpawnAnchoredPlan> => {
  const noiseSeed = NoiseSeed(seed)
  const chunks = new Map<string, Result.Result.Success<ReturnType<typeof generateChunk>>>()
  const blockAt = (x: BlockAxis, y: number, z: BlockAxis): number => {
    const coord = chunkCoordOfBlock(blockPosition(x, BlockAxis(0), z))
    const key = `${String(coord.cx)},${String(coord.cz)}`
    let chunk = chunks.get(key)
    if (chunk === undefined) {
      chunk = Result.getOrThrow(generateChunk(noiseSeed, coord))
      chunks.set(key, chunk)
    }
    const localX = x - coord.cx * CHUNK_SIZE_XZ
    const localZ = z - coord.cz * CHUNK_SIZE_XZ
    return chunk.blocks[blockIndex(localX, y, localZ)] ?? 0
  }
  const plan = planBonusChestForSpawn(noiseSeed, spawn, (x, z) => {
    const surfaceY = surfaceYForColumn((y) => blockAt(x, y, z))
    return {
      ...terrainColumnAt(noiseSeed, x, z),
      surfaceY,
      seaLevel: BlockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel),
    }
  })
  return Option.filter(plan, (candidate) => candidate.blocks.every(({ x, y, z }) =>
    y < CHUNK_HEIGHT && Result.getOrThrow(capabilitiesOfBlockId(BlockId(blockAt(x, y, z)))).replaceable))
}

export const applyBonusChestPlan = (chunk: Result.Result.Success<ReturnType<typeof generateChunk>>, plan: SpawnAnchoredPlan): Result.Result.Success<ReturnType<typeof generateChunk>> => {
  const placed = applyNaturalStructurePlansToChunk(chunk, [plan])
  return {
    ...placed,
    naturalStructureIds: [...chunk.naturalStructureIds, ...placed.naturalStructureIds],
    naturalStructureMarkers: [...chunk.naturalStructureMarkers, ...placed.naturalStructureMarkers],
  }
}

export const bonusChestChunkSource = (seed: number, plan: SpawnAnchoredPlan): ChunkSource => (coord) =>
  Effect.map(Effect.fromResult(generateChunk(NoiseSeed(seed), coord)), (chunk) => applyBonusChestPlan(chunk, plan))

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
