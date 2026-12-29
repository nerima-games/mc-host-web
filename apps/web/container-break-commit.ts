import { blockTypeOfId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { containerIdAt, durabilityForItem, WorldRevisionConflict, type InventoryServiceApi, type WorldCommitCoordinatorApi, type WorldCommitRequest } from '@nerima-games/mc-sim'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, type DroppedItemOwnerSnapshot, type DroppedItemSpawn } from '@nerima-games/mx-gameplay'
import { Effect, Result, Schema } from 'effect'

import { withDroppedItemComponents, type DroppedItemMetadata } from './dropped-item-metadata'
import { enchantedItemOf } from './enchanted-item-state'
import type { ItemMetadataStore } from './item-metadata-store'
import type { PersistedFurnaceState } from './session-persistence'

type Context = {
  readonly inventory: Pick<InventoryServiceApi, 'containerStorageSnapshot' | 'drainContainer'>
  readonly metadata: Pick<ItemMetadataStore, 'customNames' | 'containerMetadataKey' | 'deleteContainerMetadata' | 'droppedItemMetadata' | 'droppedItemMetadataKey'>
  readonly getTick: () => number
  readonly markDirty: () => void
  readonly furnaceStates?: ReadonlyMap<string, PersistedFurnaceState>
  readonly finishFurnaceBreak?: (key: string, furnace: PersistedFurnaceState) => void
}

type Prepared = {
  readonly request: WorldCommitRequest
  readonly containers: ReadonlyArray<string>
  readonly metadata: ReadonlyArray<readonly [string, DroppedItemMetadata]>
  readonly furnaces: ReadonlyArray<readonly [string, PersistedFurnaceState]>
}

export const wrapContainerBreakCommit = (
  coordinator: WorldCommitCoordinatorApi,
  context: Context,
): WorldCommitCoordinatorApi => {
  const prepare = (request: WorldCommitRequest, snapshot: DroppedItemOwnerSnapshot) => Effect.gen(function* () {
    if (request.blockWrite === undefined) return { request, containers: [], metadata: [], furnaces: [] } satisfies Prepared
    const { dimension, edits } = request.blockWrite
    const storage = yield* context.inventory.containerStorageSnapshot
    const byId = new Map(storage.containers.map((container) => [container.id, container]))
    const containers: string[] = []
    const drops: DroppedItemSpawn[] = []
    const metadata: DroppedItemMetadata[] = []
    const furnaces: Array<readonly [string, PersistedFurnaceState]> = []
    for (const edit of edits) {
      const blockType = Result.getOrThrow(blockTypeOfId(edit.block))
      const key = JSON.stringify([dimension, edit.position.x, edit.position.y, edit.position.z])
      const furnace = context.furnaceStates?.get(key)
      if (furnace !== undefined && blockType !== 'furnace' && blockType !== 'smoker' && blockType !== 'blast_furnace' && !furnaces.some(([id]) => id === key)) {
        furnaces.push([key, furnace])
        for (const stack of [furnace.state.input, furnace.state.fuel, furnace.state.output]) {
          if (stack === undefined) continue
          const at = position(PositionAxis(edit.position.x + 0.5), PositionAxis(edit.position.y + 0.5), PositionAxis(edit.position.z + 0.5))
          drops.push({ ...withDroppedItemComponents(stack), at, dimension, eligibleFromFrame: context.getTick() + 1 })
          const enchantedItem = enchantedItemOf(stack, durabilityForItem(stack.item))
          metadata.push(enchantedItem === undefined ? {} : { enchantedItem })
        }
      }
      const id = containerIdAt(dimension, edit.position)
      const container = byId.get(id)
      if (container === undefined || Result.getOrThrow(blockTypeOfId(edit.block)) === container.kind) continue
      containers.push(id)
      container.slots.forEach((stack, slot) => {
        if (stack === null) return
        const customName = context.metadata.customNames.get(context.metadata.containerMetadataKey(id, slot))
        const enchantedItem = enchantedItemOf(stack, stack.durability)
        const at = position(PositionAxis(edit.position.x + 0.5), PositionAxis(edit.position.y + 0.5), PositionAxis(edit.position.z + 0.5))
        drops.push({
          ...withDroppedItemComponents(stack), at, dimension,
          ...(customName === undefined ? {} : { customName }),
          eligibleFromFrame: context.getTick() + 1,
        })
        metadata.push({
          ...(customName === undefined ? {} : { customName }),
          ...(enchantedItem === undefined ? {} : { enchantedItem }),
        })
      })
    }
    if (drops.length === 0) return { request, containers, metadata: [], furnaces } satisfies Prepared
    const candidate = request.changes.find((change) => change.ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID)
    const initial = candidate === undefined
      ? snapshot
      : yield* Schema.decodeUnknownEffect(DroppedItemOwnerSnapshotSchema)(candidate.state).pipe(Effect.orDie)
    const next = yield* Effect.fromResult(appendDroppedItemSpawns(initial, drops, request.expectedRevision)).pipe(Effect.orDie)
    const records = next.items.slice(initial.items.length)
    const entries = records.flatMap((record, index) => {
      const value = metadata[index]
      return value === undefined || (value.customName === undefined && value.enchantedItem === undefined)
        ? []
        : [[context.metadata.droppedItemMetadataKey(dimension, String(record.id)), value] as const]
    })
    return {
      request: {
        ...request,
        changes: candidate === undefined
          ? [...request.changes, { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: next }]
          : request.changes.map((change) => change === candidate ? { ...change, state: next } : change),
      },
      containers,
      metadata: entries,
      furnaces,
    } satisfies Prepared
  })

  const finish = (prepared: Prepared) => Effect.gen(function* () {
    for (const [key, value] of prepared.metadata) context.metadata.droppedItemMetadata.set(key, value)
    for (const id of prepared.containers) {
      yield* context.inventory.drainContainer(id)
      context.metadata.deleteContainerMetadata(id)
    }
    for (const [key, furnace] of prepared.furnaces) context.finishFurnaceBreak?.(key, furnace)
    if (prepared.containers.length > 0 || prepared.furnaces.length > 0) context.markDirty()
  })

  const commit: WorldCommitCoordinatorApi['commit'] = (request) => {
    if (request.blockWrite === undefined) return coordinator.commit(request)
    return Effect.uninterruptible(Effect.gen(function* () {
      const before = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      const prepared = yield* prepare(request, before.state)
      const result = yield* coordinator.commit(prepared.request)
      yield* finish(prepared)
      return result
    }))
  }

  const commitFromSnapshot: WorldCommitCoordinatorApi['commitFromSnapshot'] = (ownerId, schema, buildRequest) =>
    Effect.uninterruptible(Effect.gen(function* () {
      const before = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      let prepared: Prepared | undefined
      const result = yield* coordinator.commitFromSnapshot(ownerId, schema, (snapshot) => Effect.gen(function* () {
        const request = yield* buildRequest(snapshot)
        if (request.blockWrite === undefined) return request
        const candidate = yield* prepare(request, before.state)
        if ((candidate.containers.length > 0 || candidate.furnaces.length > 0) && request.expectedRevision !== before.revision) {
          return yield* Effect.fail(new WorldRevisionConflict({ expected: before.revision, actual: request.expectedRevision }))
        }
        prepared = candidate
        return prepared.request
      }))
      if (prepared !== undefined) yield* finish(prepared)
      return result
    }))

  return { ...coordinator, commit, commitFromSnapshot }
}
