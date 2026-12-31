import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord, EnchantmentLevel, ITEM_TYPES, position, PositionAxis, WorldId, WorldWriteBatchSchema } from '@nerima-games/mc-kernel'
import { CONTAINER_STORAGE_SNAPSHOT_VERSION, containerIdAt, durabilityForItem, emptyBrewingState, emptyFurnaceState, itemStack, makeBrewingService, makeWorldCommitCoordinator, maxStackCountForItem, setBrewingBottle, WorldCommitCoordinator } from '@nerima-games/mc-sim'
import { CHUNK_SIZE_XZ, CHUNK_VOLUME, type ChunkSource } from '@nerima-games/mc-worldgen'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, emptyStatusEffectState, GAMEPLAY_BREWING_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, isDroppedItemBehaviour, makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Effect, Exit, Layer, Option, Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'

import { wrapContainerBreakCommit } from '../apps/web/container-break-commit'
import { makeBrewingStands } from '../apps/web/brewing-stands'
import { withEnchantments } from '../apps/web/enchanted-item-state'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { finishHostFurnaceBreak } from '../apps/web/entrypoints/host-workstations'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, loadSession, loadSessionChunks, saveSession, type PersistedFurnaceState } from '../apps/web/session-persistence'
import { snapshotOwnedSessionState } from '../apps/web/session-save-coordinator'
import { emptySessionFields } from './fixtures/u9-session'

const source: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(Option.getOrThrow(blockIdOf('air'))),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS'),
})

const setup = async (kind: 'chest' | 'shulker_box' | 'dispenser' | 'dropper' | 'hopper', capacity: number) => {
  const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', chunkSource: source, spawnX: 0.5, spawnZ: 0.5 }))
  const owners = await Effect.runPromise(Effect.fromResult(gameplayOwnerRegistrations({
    playerPose: Effect.runSync(world.player.pose),
    dimension: 'overworld',
    playerStorage: Effect.runSync(world.inventory.storageSnapshot),
    vitals: Effect.runSync(world.vitals.snapshot),
    entities: Effect.runSync(world.entities.snapshot),
  })))
  const raw = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('container-break-test'), owners, dimensions: ['overworld'],
    chunkStores: { forDimension: () => world.chunkStore },
  }))
  const metadata = createItemMetadataStore()
  let dirty = 0
  const coordinator = wrapContainerBreakCommit(raw, { inventory: world.inventory, metadata, getTick: () => 5, markDirty: () => { dirty += 1 } })
  const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
  const id = containerIdAt('overworld', at)
  await Effect.runPromise(world.inventory.restoreContainerStorage({
    version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
    containers: [{ id, kind, slots: [
      { ...Result.getOrThrow(itemStack('apple', 2)), durability: null },
      { ...Result.getOrThrow(itemStack('cobblestone', 3)), durability: null },
      ...Array.from({ length: capacity - 2 }, () => null),
    ] }],
  }))
  await Effect.runPromise(world.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
  await Effect.runPromise(world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(kind))))
  const batch = async (block: 'air' | typeof kind) => Effect.runPromise(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
    world: coordinator.worldId,
    expectedWorldRevision: Effect.runSync(coordinator.revision),
    dimension: 'overworld',
    expectedDimensionRevision: Effect.runSync(coordinator.dimensionRevision('overworld')),
    edits: [{ position: at, block: Option.getOrThrow(blockIdOf(block)) }],
  }))
  const drops = () => Effect.runSync(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items
  const containers = () => Effect.runSync(world.inventory.containerStorageSnapshot).containers
  return { at, batch, containers, coordinator, dirty: () => dirty, drops, id, metadata, raw, world }
}

describe('container destruction commits', () => {
  it.each([true, false])('drops a brewing stand once when bound=%s', async (bound) => {
    const fixture = await setup('chest', 27)
    await Effect.runPromise(fixture.world.inventory.restoreContainerStorage({ version: CONTAINER_STORAGE_SNAPSHOT_VERSION, containers: [] }))
    await Effect.runPromise(fixture.world.chunkStore.setBlock(fixture.at, Option.getOrThrow(blockIdOf('brewing_stand'))))
    const plainBottle = Result.getOrThrow(itemStack('water_bottle', 1))
    const bottle = { ...plainBottle, components: { ...plainBottle.components, customName: 'Named bottle' } }
    const contents = Result.getOrThrow(setBrewingBottle(Result.getOrThrow(emptyBrewingState()), 0, bottle))
    const stands = makeBrewingStands(bound ? { stands: [] } : { stands: [{ dimension: 'overworld', position: fixture.at, state: contents }] })
    const service = Effect.runSync(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
    if (bound) {
      await Effect.runPromise(stands.bind('overworld', fixture.at, service, fixture.raw))
      await Effect.runPromise(service.setBottle(0, bottle).pipe(Effect.provideService(WorldCommitCoordinator, fixture.raw)))
    }
    const coordinator = wrapContainerBreakCommit(fixture.raw, { inventory: fixture.world.inventory, metadata: fixture.metadata, getTick: () => 5, markDirty: () => undefined, brewing: stands })
    const batch = await fixture.batch('air')
    await Effect.runPromise(coordinator.commit({ expectedRevision: batch.expectedWorldRevision, expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [], blockWrite: batch }))
    expect(fixture.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['water_bottle', 1]])
    expect(fixture.drops()[0]?.behaviour.customName).toBe('Named bottle')
    expect(Effect.runSync(stands.snapshot(service, fixture.raw))).toEqual({ stands: [] })
    if (bound) expect(await Effect.runPromise(stands.drainBroken(fixture.raw, 6))).toBe(true)
    const again = await fixture.batch('air')
    await Effect.runPromise(coordinator.commit({ expectedRevision: again.expectedWorldRevision, expectedDimensions: [{ dimension: again.dimension, expectedRevision: again.expectedDimensionRevision }], changes: [], blockWrite: again }))
    expect(fixture.drops().map((drop) => drop.behaviour.item)).toEqual(['water_bottle'])
  })

  it('drops a late insertion once after the broken stand has settled', async () => {
    const fixture = await setup('chest', 27)
    await Effect.runPromise(fixture.world.inventory.restoreContainerStorage({ version: CONTAINER_STORAGE_SNAPSHOT_VERSION, containers: [] }))
    await Effect.runPromise(fixture.world.chunkStore.setBlock(fixture.at, Option.getOrThrow(blockIdOf('brewing_stand'))))
    const stands = makeBrewingStands()
    const service = Effect.runSync(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
    await Effect.runPromise(stands.bind('overworld', fixture.at, service, fixture.raw))
    const coordinator = wrapContainerBreakCommit(fixture.raw, { inventory: fixture.world.inventory, metadata: fixture.metadata, getTick: () => 5, markDirty: () => undefined, brewing: stands })
    const batch = await fixture.batch('air')
    await Effect.runPromise(coordinator.commit({ expectedRevision: batch.expectedWorldRevision, expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [], blockWrite: batch }))
    await Effect.runPromise(service.setBottle(0, Result.getOrThrow(itemStack('water_bottle', 1))).pipe(Effect.provideService(WorldCommitCoordinator, fixture.raw)))
    expect(await Effect.runPromise(stands.drainBroken(fixture.raw, 6))).toBe(true)
    expect(await Effect.runPromise(stands.drainBroken(fixture.raw, 7))).toBe(false)
    expect(fixture.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['water_bottle', 1]])
    expect(Effect.runSync(stands.snapshot(service, fixture.raw))).toEqual({ stands: [] })
  })

  it('settles the host furnace state and its pending advances after a successful block commit', async () => {
    const state = await setup('chest', 27)
    const key = JSON.stringify(['overworld', 1, 64, 1])
    const other = JSON.stringify(['overworld', 2, 64, 1])
    const output = Result.getOrThrow(itemStack('iron_ingot', 2))
    const furnace = { dimension: 'overworld' as const, position: state.at, state: { ...Result.getOrThrow(emptyFurnaceState()), output } }
    const furnaceStates = new Map<string, PersistedFurnaceState>([[key, furnace], [other, furnace]])
    const pending = new Map([['one', key], ['two', other], ['three', key]])
    const deferred = new Map([[key, 4], [other, 5]])
    const experience: Array<typeof output> = []
    const coordinator = wrapContainerBreakCommit(state.raw, {
      inventory: state.world.inventory, metadata: state.metadata, getTick: () => 5, markDirty: () => undefined, furnaceStates,
      finishFurnaceBreak: (id, value) => finishHostFurnaceBreak({ furnaceStates, pendingFurnaceAdvances: pending,
        deferredFurnaceAdvanceSecs: deferred, pendingFurnaceExperience: experience }, id, value),
    })
    await Effect.runPromise(state.world.inventory.drainContainer(state.id))
    await Effect.runPromise(state.world.chunkStore.setBlock(state.at, Option.getOrThrow(blockIdOf('furnace'))))
    const batch = await state.batch('air')
    await Effect.runPromise(coordinator.commit({ expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [], blockWrite: batch }))
    expect([...furnaceStates.keys()]).toEqual([other])
    expect([...pending]).toEqual([['two', other]])
    expect([...deferred]).toEqual([[other, 5]])
    expect(experience).toEqual([output])
    expect(state.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['iron_ingot', 2]])
  })

  it('rejects a furnace snapshot commit when the dropped-item snapshot is stale', async () => {
    const state = await setup('chest', 27)
    const key = JSON.stringify(['overworld', 1, 64, 1])
    const furnace = { dimension: 'overworld' as const, position: state.at, state: { ...Result.getOrThrow(emptyFurnaceState()),
      input: Result.getOrThrow(itemStack('iron_ore', 2)) } }
    const furnaceStates = new Map([[key, furnace]])
    await Effect.runPromise(state.world.inventory.drainContainer(state.id))
    await Effect.runPromise(state.world.chunkStore.setBlock(state.at, Option.getOrThrow(blockIdOf('furnace'))))
    const batch = await state.batch('air')
    const racing = { ...state.raw, commitFromSnapshot: ((ownerId, schema, build) => Effect.gen(function* () {
      const current = yield* state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      yield* state.raw.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [
        { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: current.state },
      ] })
      return yield* state.raw.commitFromSnapshot(ownerId, schema, build)
    })) satisfies typeof state.raw.commitFromSnapshot }
    const coordinator = wrapContainerBreakCommit(racing, { inventory: state.world.inventory, metadata: state.metadata,
      getTick: () => 5, markDirty: () => undefined, furnaceStates, finishFurnaceBreak: (id) => { furnaceStates.delete(id) } })
    const result = await Effect.runPromise(Effect.result(coordinator.commitFromSnapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema, (snapshot) => Effect.succeed({ expectedRevision: snapshot.revision,
        expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [],
        blockWrite: { ...batch, expectedWorldRevision: snapshot.revision } }))))
    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure._tag).toBe('WorldRevisionConflict')
    expect(furnaceStates.get(key)).toEqual(furnace)
    expect(state.drops()).toEqual([])
    expect(await Effect.runPromise(state.world.chunkStore.getBlock(state.at))).toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('furnace')) })
  })
  it.each(['furnace', 'smoker', 'blast_furnace'] as const)('settles %s contents with the block write', async (kind) => {
    const state = await setup('chest', 27)
    const key = JSON.stringify(['overworld', 1, 64, 1])
    const furnaceStates = new Map([[key, { dimension: 'overworld' as const, position: state.at, state: {
      ...Result.getOrThrow(emptyFurnaceState()), station: kind,
      input: Result.getOrThrow(itemStack('iron_ore', 2)), fuel: Result.getOrThrow(itemStack('coal', 3)), output: Result.getOrThrow(itemStack('iron_ingot', 4)),
    } }]])
    const coordinator = wrapContainerBreakCommit(state.raw, {
      inventory: state.world.inventory, metadata: state.metadata, getTick: () => 5, markDirty: () => undefined,
      furnaceStates, finishFurnaceBreak: (id: string) => { furnaceStates.delete(id) },
    })
    await Effect.runPromise(state.world.inventory.drainContainer(state.id))
    await Effect.runPromise(state.world.chunkStore.setBlock(state.at, Option.getOrThrow(blockIdOf(kind))))
    const batch = await state.batch('air')
    await Effect.runPromise(coordinator.commit({ expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [], blockWrite: batch }))
    expect(state.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['iron_ore', 2], ['coal', 3], ['iron_ingot', 4]])
    expect(furnaceStates.size).toBe(0)
  })

  it.each(['furnace', 'smoker', 'blast_furnace'] as const)('keeps %s contents on a furnace replacement or failed commit', async (kind) => {
    const state = await setup('chest', 27)
    const key = JSON.stringify(['overworld', 1, 64, 1])
    const furnace = { dimension: 'overworld' as const, position: state.at, state: {
      ...Result.getOrThrow(emptyFurnaceState()), station: kind, input: Result.getOrThrow(itemStack('iron_ore', 2)),
    } }
    const furnaceStates = new Map([[key, furnace]])
    const coordinator = wrapContainerBreakCommit(state.raw, {
      inventory: state.world.inventory, metadata: state.metadata, getTick: () => 5, markDirty: () => undefined,
      furnaceStates, finishFurnaceBreak: (id) => { furnaceStates.delete(id) },
    })
    await Effect.runPromise(state.world.inventory.drainContainer(state.id))
    await Effect.runPromise(state.world.chunkStore.setBlock(state.at, Option.getOrThrow(blockIdOf(kind))))
    const batch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
      world: coordinator.worldId, expectedWorldRevision: Effect.runSync(coordinator.revision), dimension: 'overworld',
      expectedDimensionRevision: Effect.runSync(coordinator.dimensionRevision('overworld')),
      edits: [{ position: state.at, block: Option.getOrThrow(blockIdOf('smoker')) }],
    })
    await Effect.runPromise(coordinator.commit({ expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }], changes: [], blockWrite: batch }))
    const stale = await state.batch('air')
    const owner = Effect.runSync(state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    await Effect.runPromise(state.raw.commit({ expectedRevision: owner.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: owner.state }] }))
    const failed = await Effect.runPromiseExit(coordinator.commit({ expectedRevision: stale.expectedWorldRevision,
      expectedDimensions: [{ dimension: stale.dimension, expectedRevision: stale.expectedDimensionRevision }], changes: [], blockWrite: stale }))
    expect(Exit.isFailure(failed)).toBe(true)
    expect(furnaceStates.get(key)).toEqual(furnace)
    expect(state.drops()).toEqual([])
  })
  it.each([
    ['chest', 27], ['shulker_box', 27], ['dispenser', 9], ['dropper', 9], ['hopper', 5],
  ] as const)('spills %s contents with the block write', async (kind, capacity) => {
    const state = await setup(kind, capacity)
    const at = position(PositionAxis(1.5), PositionAxis(64.5), PositionAxis(1.5))
    const initial = Effect.runSync(state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    const existing = Result.getOrThrow(appendDroppedItemSpawns(initial.state, [{ item: 'diamond', count: 1, at }], initial.revision))
    await Effect.runPromise(state.raw.commit({ expectedRevision: initial.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: existing },
    ] }))
    const before = Effect.runSync(state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    const blockDrop = Result.getOrThrow(appendDroppedItemSpawns(before.state, [{ item: kind, count: 1, at }], before.revision))
    const batch = await state.batch('air')
    await Effect.runPromise(state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: blockDrop }], blockWrite: batch,
    }))
    expect(state.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([
      ['diamond', 1], [kind, 1], ['apple', 2], ['cobblestone', 3],
    ])
    expect(state.drops().slice(2).map((drop) => drop.behaviour.eligibleFromFrame)).toEqual([6, 6])
    expect(new Set(state.drops().map((drop) => drop.id)).size).toBe(4)
    expect(state.containers()).toHaveLength(0)
    expect(state.dirty()).toBe(1)
  })

  it('leaves the container alone when the same kind is written', async () => {
    const state = await setup('chest', 27)
    const before = state.containers()
    const batch = await state.batch('chest')
    await Effect.runPromise(state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [], blockWrite: batch,
    }))
    expect(state.containers()).toEqual(before)
    expect(state.drops()).toEqual([])
    expect(state.dirty()).toBe(0)
  })

  it('does not read containers for a commit without a block write', async () => {
    const state = await setup('chest', 27)
    const owner = Effect.runSync(state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    const coordinator = wrapContainerBreakCommit(state.raw, {
      inventory: { ...state.world.inventory, containerStorageSnapshot: Effect.die('unexpected container read') },
      metadata: state.metadata,
      getTick: () => 5,
      markDirty: () => { throw new Error('unexpected dirty mark') },
    })
    await Effect.runPromise(coordinator.commit({
      expectedRevision: owner.revision, expectedDimensions: [],
      changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: owner.state }],
    }))
    expect(state.containers()).toHaveLength(1)
  })

  it('preserves a name and an incompatible enchantment on the dropped stack', async () => {
    const state = await setup('chest', 27)
    const enchantments = [{ id: 'unbreaking' as const, level: EnchantmentLevel(1) }]
    const stack = withEnchantments(Result.getOrThrow(itemStack('gravel', 1)), enchantments)
    await Effect.runPromise(state.world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id: state.id, kind: 'chest', slots: [{ ...stack, durability: null }, ...Array.from({ length: 26 }, () => null)] }],
    }))
    state.metadata.customNames.set(state.metadata.containerMetadataKey(state.id, 0), 'Named gravel')
    const batch = await state.batch('air')
    await Effect.runPromise(state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [], blockWrite: batch,
    }))
    const [drop] = state.drops()
    expect(drop?.behaviour).toMatchObject({ item: 'gravel', count: 1, customName: 'Named gravel' })
    expect(state.metadata.droppedItemMetadata.get(state.metadata.droppedItemMetadataKey('overworld', String(drop?.id))))
      .toEqual({ customName: 'Named gravel', enchantedItem: { item: 'gravel', durability: null, enchantments } })
    expect(state.metadata.customNames.size).toBe(0)
  })

  it('preserves every item in normal, maximum, named and enchanted stacks', async () => {
    const enchantments = [{ id: 'unbreaking' as const, level: EnchantmentLevel(1) }]
    for (const mode of ['normal', 'maximum', 'named', 'enchanted'] as const) {
      const state = await setup('chest', 27)
      for (let offset = 0; offset < ITEM_TYPES.length; offset += 27) {
        const items = ITEM_TYPES.slice(offset, offset + 27)
        const slots = items.map((item, slot) => {
          const count = mode === 'maximum' ? maxStackCountForItem(item) : 1
          const plain = Result.getOrThrow(itemStack(item, count))
          const stack = mode === 'enchanted' ? withEnchantments(plain, enchantments) : plain
          if (mode === 'named') state.metadata.customNames.set(state.metadata.containerMetadataKey(state.id, slot), `item-${String(offset + slot)}`)
          return { ...stack, durability: durabilityForItem(item) }
        })
        await Effect.runPromise(state.world.inventory.restoreContainerStorage({
          version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
          containers: [{ id: state.id, kind: 'chest', slots: [...slots, ...Array.from({ length: 27 - slots.length }, () => null)] }],
        }))
        await Effect.runPromise(state.world.chunkStore.setBlock(state.at, Option.getOrThrow(blockIdOf('chest'))))
        const prior = state.drops().length
        const batch = await state.batch('air')
        await Effect.runPromise(state.coordinator.commit({
          expectedRevision: batch.expectedWorldRevision,
          expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
          changes: [], blockWrite: batch,
        }))
        const drops = state.drops().slice(prior)
        expect(drops).toHaveLength(items.length)
        drops.forEach((drop, index) => {
          const item = items[index]
          const stack = slots[index]
          expect(drop.behaviour).toMatchObject({ item, count: stack?.count, durability: stack?.durability })
          const metadata = state.metadata.droppedItemMetadata.get(state.metadata.droppedItemMetadataKey('overworld', String(drop.id)))
          if (mode === 'named') expect(metadata?.customName).toBe(`item-${String(offset + index)}`)
          if (mode === 'enchanted') expect(metadata?.enchantedItem).toEqual({ item, durability: stack?.durability, enchantments })
        })
        expect(state.containers()).toHaveLength(0)
      }
    }
  })

  it('keeps both stacks in the container when the revision is stale', async () => {
    const state = await setup('chest', 27)
    const batch = await state.batch('air')
    const before = state.containers()
    const owner = Effect.runSync(state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    await Effect.runPromise(state.raw.commit({ expectedRevision: owner.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: owner.state },
    ] }))
    const result = await Effect.runPromise(Effect.result(state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [], blockWrite: batch,
    })))
    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure._tag).toBe('WorldRevisionConflict')
    expect(state.containers()).toEqual(before)
    expect(state.drops()).toEqual([])
    expect(await Effect.runPromise(state.world.chunkStore.getBlock(state.at)))
      .toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('chest')) })
    expect(state.dirty()).toBe(0)
  })

  it('keeps both stacks in the container when the chunk is unavailable', async () => {
    const state = await setup('chest', 27)
    const batch = await state.batch('air')
    const before = state.containers()
    await Effect.runPromise(state.world.chunkStore.unload(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const result = await Effect.runPromiseExit(state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [], blockWrite: batch,
    }))
    expect(Exit.isFailure(result)).toBe(true)
    expect(state.containers()).toEqual(before)
    expect(state.drops()).toEqual([])
    expect(state.dirty()).toBe(0)
  })

  it('spills contents for a block write built from a snapshot', async () => {
    const state = await setup('chest', 27)
    const batch = await state.batch('air')
    await Effect.runPromise(state.coordinator.commitFromSnapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
      (snapshot) => Effect.succeed({
        expectedRevision: snapshot.revision,
        expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
        changes: [], blockWrite: batch,
      }),
    ))
    expect(state.drops().map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['apple', 2], ['cobblestone', 3]])
    expect(state.containers()).toHaveLength(0)
  })

  it('rejects a snapshot commit if the dropped-item snapshot became stale', async () => {
    const state = await setup('chest', 27)
    const batch = await state.batch('air')
    const before = state.containers()
    const racing = {
      ...state.raw,
      commitFromSnapshot: ((ownerId, schema, build) => Effect.gen(function* () {
        const current = yield* state.raw.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
        yield* state.raw.commit({ expectedRevision: current.revision, expectedDimensions: [], changes: [
          { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: current.state },
        ] })
        return yield* state.raw.commitFromSnapshot(ownerId, schema, build)
      })) satisfies typeof state.raw.commitFromSnapshot,
    }
    const coordinator = wrapContainerBreakCommit(racing, {
      inventory: state.world.inventory, metadata: state.metadata, getTick: () => 5, markDirty: () => undefined,
    })
    const result = await Effect.runPromise(Effect.result(coordinator.commitFromSnapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema,
      (snapshot) => Effect.succeed({
        expectedRevision: snapshot.revision,
        expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
        changes: [], blockWrite: batch,
      }),
    )))
    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure._tag).toBe('WorldRevisionConflict')
    expect(state.containers()).toEqual(before)
    expect(state.drops()).toEqual([])
    expect(await Effect.runPromise(state.world.chunkStore.getBlock(state.at)))
      .toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('chest')) })
  })

  it('does not reject a non-container block write after an intervening owner commit', async () => {
    const state = await setup('chest', 27)
    const at = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2))
    const expectedDimensionRevision = Effect.runSync(state.raw.dimensionRevision('overworld'))
    let intervened = false
    const racing = {
      ...state.raw,
      commitFromSnapshot: ((ownerId, schema, buildRequest) => Effect.gen(function* () {
        if (ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID && !intervened) {
          const snapshot = yield* state.raw.snapshot(ownerId, DroppedItemOwnerSnapshotSchema)
          intervened = true
          yield* state.raw.commit({
            expectedRevision: snapshot.revision,
            expectedDimensions: [],
            changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: snapshot.state }],
          })
        }
        return yield* state.raw.commitFromSnapshot(ownerId, schema, buildRequest)
      })) satisfies typeof state.raw.commitFromSnapshot,
    }
    const coordinator = wrapContainerBreakCommit(racing, {
      inventory: state.world.inventory, metadata: state.metadata, getTick: () => 5, markDirty: () => undefined,
    })
    const result = await Effect.runPromiseExit(coordinator.commitFromSnapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
      (snapshot) => Effect.succeed({
        expectedRevision: snapshot.revision,
        expectedDimensions: [{ dimension: 'overworld', expectedRevision: expectedDimensionRevision }],
        changes: [],
        blockWrite: Schema.decodeUnknownSync(WorldWriteBatchSchema)({
          world: state.raw.worldId,
          expectedWorldRevision: snapshot.revision,
          dimension: 'overworld',
          expectedDimensionRevision,
          edits: [{ position: at, block: Option.getOrThrow(blockIdOf('stone')) }],
        }),
      }),
    ))
    expect(Exit.isSuccess(result)).toBe(true)
    expect(await Effect.runPromise(state.world.chunkStore.getBlock(at)))
      .toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('stone')) })
    expect(state.containers()).toHaveLength(1)
    expect(state.drops()).toEqual([])
  })

  it.each(['before', 'after'] as const)('saves all items after a frame fails %s the commit', async (failurePoint) => {
    const state = await setup('chest', 27)
    const batch = await state.batch('air')
    const commit = state.coordinator.commit({
      expectedRevision: batch.expectedWorldRevision,
      expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
      changes: [], blockWrite: batch,
    })
    const crash = Effect.die(new Error('frame failure'))
    const frame = createHostFrameBoundary().frameBoundary
    const result = await Effect.runPromiseExit(frame.frame(failurePoint === 'before' ? crash : Effect.andThen(commit, crash)))
    expect(Exit.isFailure(result)).toBe(true)
    const ownerIds = {
      player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID,
    }
    const owned = await Effect.runPromise(snapshotOwnedSessionState(state.coordinator, ownerIds, (roster) => ({
      ...EMPTY_ENTITY_ROSTERS,
      overworld: {
        entities: roster.entities.filter((entity) => entity.dimension === 'overworld')
          .map(({ id, kind, feetPosition, healthPoints, behaviour }) => ({ id, kind, feetPosition, healthPoints, behaviour })),
        nextSerial: roster.nextSerial,
      },
    })))
    const session = {
      ...emptySessionFields, ...owned, seed: 1,
      containerStorage: await Effect.runPromise(state.world.inventory.containerStorageSnapshot),
      time: { ticks: 0, dayLengthTicks: 24_000 }, weather: { weather: 'clear' as const, remainingSecs: 120 },
      redstone: { levers: [], outputs: [] }, furnaces: [], portals: [],
      villagers: EMPTY_VILLAGER_STATE, brewing: { stands: [] },
      statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
    }
    const chunk = await Effect.runPromise(state.world.chunkStore.snapshot(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    expect(chunk).toBeDefined()
    if (chunk === undefined) throw new Error('chunk is not resident')
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const layer = Layer.succeed(StoragePort, storage)
    await Effect.runPromise(Effect.provide(saveSession({
      sessionId: 'crash-container', revision: 'r1', metadata: { name: 'Crash', mode: 'survival', difficulty: 'normal' },
      state: session, chunks: [{ dimension: 'overworld', chunk }],
    }), layer))
    const loaded = Option.getOrThrow(await Effect.runPromise(Effect.provide(loadSession('crash-container'), layer)))
    const chunks = await Effect.runPromise(Effect.provide(loadSessionChunks(loaded), layer))
    expect(chunks).toHaveLength(1)
    const restored = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({ dimension: 'overworld', chunkSource: () => Effect.succeed(chunks[0]!.chunk), spawnX: 0.5, spawnZ: 0.5 }))
    await Effect.runPromise(restored.inventory.restoreContainerStorage(loaded.state.containerStorage))
    await Effect.runPromise(restored.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const containerCount = (await Effect.runPromise(restored.inventory.containerStorageSnapshot)).containers
      .flatMap((container) => container.slots).reduce((sum, stack) => sum + (stack?.count ?? 0), 0)
    const dropCount = loaded.state.entities.overworld.entities.reduce((sum, entity) =>
      sum + (isDroppedItemBehaviour(entity.behaviour) ? entity.behaviour.count : 0), 0)
    expect(containerCount + dropCount).toBe(5)
    expect(await Effect.runPromise(restored.chunkStore.getBlock(state.at))).toEqual({
      _tag: 'Block', block: Option.getOrThrow(blockIdOf(failurePoint === 'before' ? 'chest' : 'air')),
    })
  })
})
