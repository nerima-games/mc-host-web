import { blockTypeOfId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { BrewingServiceStateSchema, containerIdAt, emptyBrewingState, WorldRevisionConflict, type InventoryServiceApi, type WorldCommitCoordinatorApi, type WorldCommitRequest } from '@nerima-games/mc-sim'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, GAMEPLAY_BREWING_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, type DroppedItemOwnerSnapshot, type DroppedItemSpawn } from '@nerima-games/mx-gameplay'
import { Effect, Result, Schema } from 'effect'

import { withDroppedItemComponents, type DroppedItemMetadata } from './dropped-item-metadata'
import { enchantedItemOf } from './enchanted-item-state'
import type { ItemMetadataStore } from './item-metadata-store'
import { brewingDrops, type makeBrewingStands } from './brewing-stands'

type Context = {
  readonly inventory: Pick<InventoryServiceApi, 'containerStorageSnapshot' | 'drainContainer'>
  readonly metadata: Pick<ItemMetadataStore, 'customNames' | 'containerMetadataKey' | 'deleteContainerMetadata' | 'droppedItemMetadata' | 'droppedItemMetadataKey'>
  readonly getTick: () => number
  readonly markDirty: () => void
  readonly brewing?: ReturnType<typeof makeBrewingStands>
  readonly hasPendingBrewing?: () => boolean
}

type Prepared = {
  readonly request: WorldCommitRequest
  readonly containers: ReadonlyArray<string>
  readonly metadata: ReadonlyArray<readonly [string, DroppedItemMetadata]>
  readonly brewing: ReadonlyArray<{ dimension: import('@nerima-games/mc-worldgen').Dimension; position: { x: number; y: number; z: number }; pending: boolean }>
}

export const wrapContainerBreakCommit = (
  coordinator: WorldCommitCoordinatorApi,
  context: Context,
): WorldCommitCoordinatorApi => {
  const prepare = (request: WorldCommitRequest, snapshot: DroppedItemOwnerSnapshot) => Effect.gen(function* () {
    if (request.blockWrite === undefined) return { request, containers: [], metadata: [], brewing: [] } satisfies Prepared
    const { dimension, edits } = request.blockWrite
    const storage = yield* context.inventory.containerStorageSnapshot
    const byId = new Map(storage.containers.map((container) => [container.id, container]))
    const containers: string[] = []
    const drops: DroppedItemSpawn[] = []
    const metadata: DroppedItemMetadata[] = []
    const brewing: Array<Prepared['brewing'][number]> = []
    let changes = request.changes
    for (const edit of edits) {
      if (context.brewing !== undefined && Result.getOrThrow(blockTypeOfId(edit.block)) !== 'brewing_stand') {
        const isBound = context.brewing.isBound(dimension, edit.position)
        let state = context.brewing.stored(dimension, edit.position)
        if (isBound) {
          const owner = yield* coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
          if (owner.revision !== request.expectedRevision) return yield* Effect.fail(new WorldRevisionConflict({ expected: request.expectedRevision, actual: owner.revision }))
          const candidate = changes.find((change) => change.ownerId === GAMEPLAY_BREWING_OWNER_ID)
          state = candidate === undefined ? owner.state : yield* Schema.decodeUnknownEffect(BrewingServiceStateSchema)(candidate.state)
          const cleared = { ownerId: GAMEPLAY_BREWING_OWNER_ID, state: Result.getOrThrow(emptyBrewingState()) }
          changes = candidate === undefined ? [...changes, cleared] : changes.map((change) => change === candidate ? cleared : change)
        }
        if (state !== undefined || isBound) {
          const contents = state === undefined ? [] : brewingDrops(dimension, edit.position, state, context.getTick())
          drops.push(...contents)
          metadata.push(...contents.map(() => ({})))
          brewing.push({ dimension, position: edit.position, pending: isBound && (context.hasPendingBrewing?.() ?? false) })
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
    if (drops.length === 0) return { request: { ...request, changes }, containers, metadata: [], brewing } satisfies Prepared
    const candidate = changes.find((change) => change.ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID)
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
          ? [...changes, { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: next }]
          : changes.map((change) => change === candidate ? { ...change, state: next } : change),
      },
      containers,
      metadata: entries,
      brewing,
    } satisfies Prepared
  })

  const finish = (prepared: Prepared) => Effect.gen(function* () {
    for (const [key, value] of prepared.metadata) context.metadata.droppedItemMetadata.set(key, value)
    for (const id of prepared.containers) {
      yield* context.inventory.drainContainer(id)
      context.metadata.deleteContainerMetadata(id)
    }
    for (const stand of prepared.brewing) context.brewing?.finishBreak(stand.dimension, stand.position, stand.pending)
    if (prepared.containers.length > 0 || prepared.brewing.length > 0) context.markDirty()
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
        if ((candidate.containers.length > 0 || candidate.brewing.length > 0) && request.expectedRevision !== before.revision) {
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
