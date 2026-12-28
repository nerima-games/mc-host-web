import { assert, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { CONTAINER_STORAGE_SNAPSHOT_VERSION, containerIdAt, itemStack, WorldRevisionConflict } from '@nerima-games/mc-sim'
import { DroppedItemOwnerSnapshotSchema, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, requestBlockBreak } from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'

import { wrapContainerBreakCommit } from '../apps/web/container-break-commit'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { FLOOR_Y, makeArena } from './helpers/gameplay-arena'

it.effect('retries a conflicted gameplay break without losing or duplicating contents', () => Effect.gen(function* () {
  const metadata = createItemMetadataStore()
  const at = blockPosition(BlockAxis(8), BlockAxis(FLOOR_Y + 1), BlockAxis(5))
  let rejected = false
  const arena = yield* makeArena('cow', 12, false, (coordinator, inventory) => wrapContainerBreakCommit({
    ...coordinator,
    commit: (request) => {
      if (!rejected && request.blockWrite?.edits.some((edit) => edit.position.x === at.x && edit.position.y === at.y && edit.position.z === at.z)) {
        rejected = true
        return Effect.fail(new WorldRevisionConflict({ expected: request.expectedRevision, actual: request.expectedRevision }))
      }
      return coordinator.commit(request)
    },
  }, { inventory, metadata, getTick: () => 0, markDirty: () => undefined }))
  const chest = yield* Effect.fromOption(blockIdOf('chest'))
  const air = yield* Effect.fromOption(blockIdOf('air'))
  const apple = yield* Effect.fromResult(itemStack('apple', 2))
  const id = containerIdAt('overworld', at)
  yield* arena.owned.views.inventory.restoreContainerStorage({
    version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
    containers: [{ id, kind: 'chest', slots: [{ ...apple, durability: null }, ...Array.from({ length: 26 }, () => null)] }],
  })
  yield* arena.chunkStore.setBlock(at, chest)
  yield* requestBlockBreak(arena.gameplayState, at)
  yield* arena.tick
  assert.isTrue(rejected)
  assert.deepStrictEqual(yield* arena.chunkStore.getBlock(at), { _tag: 'Block', block: chest })
  assert.strictEqual((yield* arena.owned.views.inventory.containerStorageSnapshot).containers.length, 1)
  assert.isEmpty((yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items)
  yield* arena.tick
  assert.deepStrictEqual(yield* arena.chunkStore.getBlock(at), { _tag: 'Block', block: air })
  assert.strictEqual((yield* arena.owned.views.inventory.containerStorageSnapshot).containers.length, 0)
  const drops = (yield* arena.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items
  assert.strictEqual(drops.filter((drop) => drop.behaviour.item === 'apple').reduce((sum, drop) => sum + drop.behaviour.count, 0), 2)
}))
