import { BlockAddressSchema, BlockAxis, BlockId, WorldId, blockIdOf, blockPosition, capabilitiesOfBlockId, chunkCoordOfBlock, type ChunkCoord } from '@nerima-games/mc-kernel'
import { bonusChestStructureId, containerStorageOwnerRegistration, EntitySerial, makeContainerStorageService, makeWorldCommitCoordinator, rollBonusChestSlots, WorldCommitCoordinator } from '@nerima-games/mc-sim'
import { blockIndex, CHUNK_HEIGHT, DEFAULT_TERRAIN_LEVELS, generatedChunkSource, generatedDimensionChunkSource, NoiseSeed, type ChunkSource } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { applyBonusChestPlan, bonusChestPlan, initializeBonusChest, surfaceYForColumn } from '../apps/web/bonus-chest'
import { createDroppedItemLifetimeTracker } from '../apps/web/dropped-item-lifetime'
import { locateNewWorldSpawn } from '../apps/web/entrypoints/host-world'
import { initializeSessionWorld } from '../apps/web/session-world'
import { EMPTY_ENTITY_ROSTERS } from '../apps/web/session-persistence'

const createSession = async (seed: number, enabled: boolean, loaded = false, serverSeed?: number) => Result.getOrThrow(await initializeSessionWorld({
  loadedSession: loaded ? Option.some({ state: { seed, entities: EMPTY_ENTITY_ROSTERS } }) : Option.none(),
  initialDimension: 'overworld', worldSeed: seed, bonusChestEnabled: enabled, serverSeed,
  loadSavedChunks: async () => {},
  locateNewWorldSpawn,
  // As the host does, a loaded world keeps its spawn column instead of searching for one again.
  makeWorld: ({ seed: activeSeed, chunkSource, dimension }) => Effect.runPromise(makeGeneratedWorld({ seed: activeSeed, chunkSource, dimension, ...(loaded ? { spawnX: 0.5, spawnZ: 0.5 } : {}) })),
  restoreEntities: () => {},
  snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
  droppedItemLifetime: createDroppedItemLifetimeTracker(),
  droppedItemMetadata: new Map(),
  droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
  droppedItemMetadataFromBehaviour: () => ({}),
}))

/** Neither source keeps its chunks, and generating one dominates this file's run time. */
const readOnce = (source: ChunkSource) => {
  const chunks = new Map<string, Promise<Effect.Success<ReturnType<ChunkSource>>>>()
  return (coord: ChunkCoord) => {
    const key = `${String(coord.cx)},${String(coord.cz)}`
    const chunk = chunks.get(key) ?? Effect.runPromise(source(coord))
    chunks.set(key, chunk)
    return chunk
  }
}

describe('bonus chest', () => {
  it.each([0, 1, 3, 7])('places and preserves a bonus chest for seed %i', async (seed) => {
    const session = await createSession(seed, true)
    const pose = await Effect.runPromise(session.world.player.pose)
    const spawn = { x: BlockAxis(Math.floor(pose.feetPosition.x)), z: BlockAxis(Math.floor(pose.feetPosition.z)) }
    const plan = Option.getOrThrow(session.bonusChest)
    const inventory = session.world.inventory
    await Effect.runPromise(initializeBonusChest(inventory, plan))
    const position = blockPosition(plan.origin.x, plan.origin.y, plan.origin.z)
    const chest = await Effect.runPromise(inventory.containerSnapshotAt('overworld', position))
    expect(chest?.slots).toEqual(rollBonusChestSlots(Result.getOrThrow(bonusChestStructureId(plan.id))))
    expect((await Effect.runPromise(inventory.containerStorageSnapshot)).containers).toEqual([chest])
    const ranges = { wooden_axe: [1, 1], wooden_pickaxe: [1, 1], stone_axe: [1, 1], stone_pickaxe: [1, 1], oak_log: [3, 10], oak_planks: [1, 12], stick: [1, 12], apple: [1, 5], bread: [1, 3], cod: [1, 2] } as const
    const contents = chest?.slots.filter((slot) => slot !== null) ?? []
    expect(contents).toHaveLength(Object.keys(ranges).length)
    for (const [item, [min, max]] of Object.entries(ranges)) {
      const stacks = contents.filter((slot) => slot.item === item)
      expect(stacks).toHaveLength(1)
      expect(stacks[0]?.count).toBeGreaterThanOrEqual(min)
      expect(stacks[0]?.count).toBeLessThanOrEqual(max)
    }
    const occupiedSlot = chest?.slots.findIndex((slot) => slot !== null) ?? -1
    expect(occupiedSlot).toBeGreaterThanOrEqual(0)
    await Effect.runPromise(inventory.extractOneContainerItemAt('overworld', position, occupiedSlot))
    const afterTaking = await Effect.runPromise(inventory.containerSnapshotAt('overworld', position))
    expect(afterTaking).not.toEqual(chest)
    const saved = await Effect.runPromise(inventory.containerStorageSnapshot)
    expect(saved.containers).toHaveLength(1)
    const reloaded = await createSession(seed, true, true)
    await Effect.runPromise(reloaded.world.inventory.restoreContainerStorage(saved))
    expect(reloaded.bonusChest).toEqual(Option.none())
    expect(await Effect.runPromise(reloaded.world.inventory.containerSnapshotAt('overworld', position))).toEqual(afterTaking)
    const readGenerated = readOnce(generatedChunkSource(NoiseSeed(seed)))
    const original = await readGenerated(chunkCoordOfBlock(position))
    const localX = ((position.x % 16) + 16) % 16
    const localZ = ((position.z % 16) + 16) % 16
    const atChest = BlockId(original.blocks[blockIndex(localX, position.y, localZ)] ?? 0)
    const belowChest = BlockId(original.blocks[blockIndex(localX, position.y - 1, localZ)] ?? 0)
    expect(Result.getOrThrow(capabilitiesOfBlockId(atChest)).replaceable).toBe(true)
    expect(Result.getOrThrow(capabilitiesOfBlockId(belowChest)).validSpawnSurface).toBe(true)
    const readSession = readOnce(session.chunkSourceFor('overworld'))
    const netherSource = session.chunkSourceFor('nether')
    const markerCoord = chunkCoordOfBlock(position)
    const nether = await Effect.runPromise(netherSource(markerCoord))
    const base = await Effect.runPromise(generatedDimensionChunkSource(NoiseSeed(seed), 'nether')(markerCoord))
    expect(nether.blocks).toEqual(base.blocks)
    for (const placement of plan.blocks) {
      const coord = chunkCoordOfBlock(blockPosition(placement.x, placement.y, placement.z))
      const chunk = await readSession(coord)
      const x = ((placement.x % 16) + 16) % 16
      const z = ((placement.z % 16) + 16) % 16
      expect(chunk.blocks[blockIndex(x, placement.y, z)]).toBe(placement.block)
      expect(chunk.blocks[blockIndex(x, placement.y - 1, z)]).not.toBe(0)
      const generated = await readGenerated(coord)
      expect(placement.y).toBe(surfaceYForColumn((y) => generated.blocks[blockIndex(x, y, z)] ?? 0) + 1)
      expect(placement.y - 1).toBeGreaterThanOrEqual(DEFAULT_TERRAIN_LEVELS.seaLevel)
    }
    expect(bonusChestPlan(seed, spawn)).toEqual(Option.some(plan))
  })

  it.each([12, 36])('creates a world without a bonus plan for seed %i', async (seed) => {
    const session = Result.getOrThrow(await initializeSessionWorld({
      loadedSession: Option.none(), initialDimension: 'overworld', worldSeed: seed, bonusChestEnabled: true,
      loadSavedChunks: async () => { throw new Error('unexpected save load') },
      locateNewWorldSpawn,
      makeWorld: ({ seed: activeSeed, chunkSource, dimension }) => Effect.runPromise(makeGeneratedWorld({ seed: activeSeed, chunkSource, dimension })),
      restoreEntities: () => {},
      snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
      droppedItemLifetime: createDroppedItemLifetimeTracker(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      droppedItemMetadataFromBehaviour: () => ({}),
    }))
    expect(session.bonusChest).toEqual(Option.none())
    expect((await Effect.runPromise(session.world.inventory.containerStorageSnapshot)).containers).toEqual([])
  })

  it('does not plan a chest when the option is off', async () => {
    const session = await createSession(0, false)
    expect(session.bonusChest).toEqual(Option.none())
    expect((await Effect.runPromise(session.world.inventory.containerStorageSnapshot)).containers).toEqual([])
  })

  it.each([12, 36])('returns no plan when the footprint is blocked (seed %i)', (seed) => {
    expect(bonusChestPlan(seed, { x: BlockAxis(0), z: BlockAxis(0) })).toEqual(Option.none())
  })

  it('scans the full height of a column', () => {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    expect(surfaceYForColumn((y) => y === 97 ? stone : 0)).toBe(97)
    expect(surfaceYForColumn((y) => y === CHUNK_HEIGHT - 1 ? stone : 0)).toBe(CHUNK_HEIGHT - 1)
  })

  it('accepts a footprint at sea level', () => {
    const plan = Option.getOrThrow(bonusChestPlan(7, { x: BlockAxis(0), z: BlockAxis(0) }))
    expect(plan.origin).toEqual({ x: 2, y: 64, z: 3 })
    expect(Math.min(...plan.blocks.map(({ y }) => y - 1))).toBe(DEFAULT_TERRAIN_LEVELS.seaLevel)
  })

  it('preserves original structure metadata and adds the loot marker', async () => {
    const plan = Option.getOrThrow(bonusChestPlan(0, { x: BlockAxis(0), z: BlockAxis(0) }))
    const position = blockPosition(plan.origin.x, plan.origin.y, plan.origin.z)
    const chunk = await Effect.runPromise(generatedChunkSource(NoiseSeed(0))(chunkCoordOfBlock(position)))
    const marker = { ...plan.markers[0]!, structureId: 'original', structureKind: 'bonus-chest' as const }
    const original = { ...chunk, naturalStructureIds: ['original'], naturalStructureMarkers: [marker] }
    const result = applyBonusChestPlan(original, plan)
    expect(result.naturalStructureIds).toContain('original')
    expect(result.naturalStructureIds).toContain(plan.id)
    expect(result.naturalStructureMarkers).toContainEqual(marker)
    expect(result.naturalStructureMarkers).toContainEqual({ ...plan.markers[0], structureId: plan.id, structureKind: 'bonus-chest' })
  })

  it('does not plan a chest when the server supplies the seed', async () => {
    const session = await createSession(0, true, false, 0)
    expect(session.bonusChest).toEqual(Option.none())
  })

  it('scans past fluids and vegetation down to the bottom of a column', () => {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const lava = Option.getOrThrow(blockIdOf('lava'))
    const leaves = Option.getOrThrow(blockIdOf('oak_leaves'))
    expect(surfaceYForColumn((y) => y === 12 ? stone : y === 13 ? lava : leaves)).toBe(12)
    expect(surfaceYForColumn((y) => y === 0 ? stone : leaves)).toBe(0)
  })

  it('rolls from the structure id supplied to the container service', async () => {
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('bonus-service'), owners: [containerStorageOwnerRegistration()] }))
    const service = await Effect.runPromise(makeContainerStorageService().pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    const address = Schema.decodeUnknownSync(BlockAddressSchema)({ dimension: 'overworld', position: { x: -2, y: 70, z: 5 } })
    const id = Result.getOrThrow(bonusChestStructureId('bonus-chest:-42:-7:8'))
    await Effect.runPromise(service.createBonusChestAt(address, id))
    expect((await Effect.runPromise(service.containerSnapshotAt(address)))?.slots).toEqual(rollBonusChestSlots(id))
    expect(rollBonusChestSlots(id)).not.toEqual(rollBonusChestSlots(Result.getOrThrow(bonusChestStructureId('bonus-chest:-42:-7:-8'))))
  })

  it('validates negative and varied spawn coordinates in structure ids', () => {
    for (const [seed, x, z] of [[-42, -7, 0], [-42, -7, 8], [-42, -7, -8]] as const) {
      const id = `bonus-chest:${String(seed)}:${String(x)}:${String(z)}`
      expect(Result.isSuccess(bonusChestStructureId(id))).toBe(true)
    }
    for (const id of ['bonus-chest::-7:0', 'bonus-chest:-42::0', 'bonus-chest:-42:-7:']) {
      expect(Result.isFailure(bonusChestStructureId(id))).toBe(true)
    }
  })
})
