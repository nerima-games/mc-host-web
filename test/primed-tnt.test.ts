import { assert, describe, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { CONTAINER_STORAGE_SNAPSHOT_VERSION, containerIdAt, DEFAULT_TNT_FUSE_SECS, emptyFurnaceState, itemStack, TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { CREEPER_FUSE_SECS, DroppedItemOwnerSnapshotSchema, GAMEPLAY_DROPPED_ITEMS_OWNER_ID } from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'
import { wrapContainerBreakCommit } from '../apps/web/container-break-commit'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { litTntRenderDescriptors } from '../apps/web/lit-tnt'
import { makeFireDispenser } from '../apps/web/redstone-dispense'
import { FIXED_TICK_SECS } from '../apps/web/tick/fixed-step-frame'
import { FLOOR_Y, makeArena } from './helpers/gameplay-arena'

const FUSE_TICKS = Math.ceil(DEFAULT_TNT_FUSE_SECS / FIXED_TICK_SECS)

describe('primed TNT through the host wiring', () => {
  it.effect('drops furnace contents destroyed by TNT', () => Effect.gen(function* () {
    const at = blockPosition(BlockAxis(9), BlockAxis(FLOOR_Y), BlockAxis(12))
    const key = JSON.stringify(['overworld', at.x, at.y, at.z])
    const input = yield* Effect.fromResult(itemStack('iron_ore', 2))
    const furnaceStates = new Map([[key, { dimension: 'overworld' as const, position: at, state: { ...(yield* Effect.fromResult(emptyFurnaceState())), input } }]])
    const metadata = createItemMetadataStore()
    const arena = yield* makeArena('cow', 12, false, (coordinator, inventory) => wrapContainerBreakCommit(coordinator, {
      inventory, metadata, getTick: () => 0, markDirty: () => undefined, furnaceStates,
      finishFurnaceBreak: (id: string) => { furnaceStates.delete(id) },
    }))
    yield* arena.chunkStore.setBlock(at, yield* Effect.fromOption(blockIdOf('furnace')))
    yield* makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')
    for (let tick = 0; tick < FUSE_TICKS * 1.5; tick += 1) yield* arena.tick
    const drops = yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    assert.strictEqual(drops.state.items.filter((drop) => drop.behaviour.item === 'iron_ore').reduce((sum, drop) => sum + drop.behaviour.count, 0), 2)
    assert.strictEqual(furnaceStates.size, 0)
  }))
  it.effect('drops the contents of a container destroyed by TNT', () => Effect.gen(function* () {
    const metadata = createItemMetadataStore()
    const arena = yield* makeArena('cow', 12, false, (coordinator, inventory) => wrapContainerBreakCommit(coordinator, {
      inventory, metadata, getTick: () => 0, markDirty: () => undefined,
    }))
    const chest = yield* Effect.fromOption(blockIdOf('chest'))
    const air = yield* Effect.fromOption(blockIdOf('air'))
    const at = blockPosition(BlockAxis(9), BlockAxis(FLOOR_Y), BlockAxis(12))
    const id = containerIdAt('overworld', at)
    const apple = yield* Effect.fromResult(itemStack('apple', 2))
    yield* arena.owned.views.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id, kind: 'chest', slots: [{ ...apple, durability: null }, ...Array.from({ length: 26 }, () => null)] }],
    })
    yield* arena.chunkStore.setBlock(at, chest)
    const fire = makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })
    yield* fire('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')
    for (let tick = 0; tick < FUSE_TICKS * 1.5; tick += 1) yield* arena.tick
    const drops = yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    assert.deepStrictEqual(yield* arena.chunkStore.getBlock(at), { _tag: 'Block', block: air })
    assert.strictEqual((yield* arena.owned.views.inventory.containerStorageSnapshot).containers.length, 0)
    assert.strictEqual(drops.state.items.filter((drop) => drop.behaviour.item === 'apple').reduce((sum, drop) => sum + drop.behaviour.count, 0), 2)
  }))

  it.effect('breaks the floor under TNT a dispenser lit once its fuse has run down', () => Effect.gen(function* () {
    const arena = yield* makeArena('cow', 12)
    const stone = yield* Effect.fromOption(blockIdOf('stone'))
    const air = yield* Effect.fromOption(blockIdOf('air'))
    const underTnt = blockPosition(BlockAxis(9), BlockAxis(FLOOR_Y), BlockAxis(12))
    const observed = Effect.map(
      arena.coordinator.observe(
        TNT_REPLICATED_OWNER_ID,
        TntServiceSnapshotSchema,
        [{ dimension: 'overworld', position: underTnt }],
      ),
      ({ state, blocks }) => ({ fuses: state.tnts.map((tnt) => tnt.state.kind), floor: blocks[0]?.reading }),
    )
    const fire = makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })
    yield* fire('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')

    for (let tick = 0; tick < FUSE_TICKS / 2; tick += 1) yield* arena.tick
    assert.deepStrictEqual(yield* observed, { fuses: ['primed'], floor: { _tag: 'Block', block: stone } })

    for (let tick = 0; tick < FUSE_TICKS; tick += 1) yield* arena.tick
    assert.deepStrictEqual(yield* observed, { fuses: ['detonated'], floor: { _tag: 'Block', block: air } })
  }))

  it.effect('draws lit TNT in its own dimension until it goes off', () => Effect.gen(function* () {
    const arena = yield* makeArena('cow', 12)
    const drawn = litTntRenderDescriptors(arena.coordinator, 'overworld')
    assert.isEmpty(yield* drawn)
    const fire = makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })
    yield* fire('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')

    assert.deepStrictEqual(
      (yield* drawn).map(({ kind, feetPosition }) => ({ kind, feetPosition })),
      [{ kind: 'tnt', feetPosition: { x: 9.5, y: FLOOR_Y + 1, z: 12.5 } }],
    )
    assert.isEmpty(yield* litTntRenderDescriptors(arena.coordinator, 'nether'))

    for (let tick = 0; tick < FUSE_TICKS * 1.5; tick += 1) yield* arena.tick
    assert.isEmpty(yield* drawn)
  }))
})

describe('creeper explosion through the host wiring', () => {
  it.effect('drops furnace contents destroyed by a creeper', () => Effect.gen(function* () {
    const at = blockPosition(BlockAxis(8), BlockAxis(FLOOR_Y), BlockAxis(3))
    const key = JSON.stringify(['overworld', at.x, at.y, at.z])
    const input = yield* Effect.fromResult(itemStack('iron_ore', 2))
    const furnaceStates = new Map([[key, { dimension: 'overworld' as const, position: at, state: { ...(yield* Effect.fromResult(emptyFurnaceState())), input } }]])
    const metadata = createItemMetadataStore()
    const arena = yield* makeArena('creeper', 2, false, (coordinator, inventory) => wrapContainerBreakCommit(coordinator, {
      inventory, metadata, getTick: () => 0, markDirty: () => undefined, furnaceStates,
      finishFurnaceBreak: (id: string) => { furnaceStates.delete(id) },
    }))
    yield* arena.chunkStore.setBlock(at, yield* Effect.fromOption(blockIdOf('furnace')))
    for (let tick = 0; tick < Math.ceil(CREEPER_FUSE_SECS / FIXED_TICK_SECS) * 2; tick += 1) yield* arena.tick
    const drops = yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    assert.strictEqual(drops.state.items.filter((drop) => drop.behaviour.item === 'iron_ore').reduce((sum, drop) => sum + drop.behaviour.count, 0), 2)
    assert.strictEqual(furnaceStates.size, 0)
  }))
  it.effect('drops the contents of a container destroyed by a creeper', () => Effect.gen(function* () {
    const metadata = createItemMetadataStore()
    const arena = yield* makeArena('creeper', 2, false, (coordinator, inventory) => wrapContainerBreakCommit(coordinator, {
      inventory, metadata, getTick: () => 0, markDirty: () => undefined,
    }))
    const chest = yield* Effect.fromOption(blockIdOf('chest'))
    const air = yield* Effect.fromOption(blockIdOf('air'))
    const at = blockPosition(BlockAxis(8), BlockAxis(FLOOR_Y), BlockAxis(3))
    const id = containerIdAt('overworld', at)
    const apple = yield* Effect.fromResult(itemStack('apple', 2))
    yield* arena.owned.views.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id, kind: 'chest', slots: [{ ...apple, durability: null }, ...Array.from({ length: 26 }, () => null)] }],
    })
    yield* arena.chunkStore.setBlock(at, chest)
    const ticks = Math.ceil(CREEPER_FUSE_SECS / FIXED_TICK_SECS) * 2
    for (let tick = 0; tick < ticks; tick += 1) yield* arena.tick
    const drops = yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    assert.deepStrictEqual(yield* arena.chunkStore.getBlock(at), { _tag: 'Block', block: air })
    assert.strictEqual((yield* arena.owned.views.inventory.containerStorageSnapshot).containers.length, 0)
    assert.strictEqual(drops.state.items.filter((drop) => drop.behaviour.item === 'apple').reduce((sum, drop) => sum + drop.behaviour.count, 0), 2)
  }))
})
