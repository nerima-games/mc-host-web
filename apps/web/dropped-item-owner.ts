import { EntityHealthPoints, StackCount, type Dimension, type Position } from '@nerima-games/mc-kernel'
import type { Entity, ReplicatedOwnerUnknown, WorldCommitCoordinatorApi, WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import {
  appendDroppedItemSpawns,
  DROPPED_ITEM_KIND,
  DroppedItemOwnerSnapshotSchema,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  isDroppedItemBehaviour,
  type DroppedItemBehaviour,
  type DroppedItemOwnerSnapshot,
  type DroppedItemSpawn,
  type DroppedItemSpawnError,
  type GameplayEntityRoster,
  type MobBehaviour,
  type MobRoster,
} from '@nerima-games/mx-gameplay'
import { Effect, type Schema } from 'effect'

import { droppedItemBehaviourOf } from './dropped-item-metadata'

type DroppedItemRecord = DroppedItemOwnerSnapshot['items'][number]

const AT_REST = { x: 0, y: 0, z: 0 }

/** A record without a dimension belongs to the one the player is in. */
export const isDropInDimension = (drop: DroppedItemRecord, dimension: Dimension): boolean =>
  drop.dimension === undefined || drop.dimension === dimension

export const entityOfDrop = ({ id, feetPosition, behaviour }: DroppedItemRecord): Entity<MobBehaviour> => ({
  id,
  kind: DROPPED_ITEM_KIND,
  feetPosition,
  healthPoints: EntityHealthPoints(1),
  behaviour: droppedItemBehaviourOf(behaviour),
})

type DroppedItemEntity<Held extends Entity<MobBehaviour> = Entity<MobBehaviour>> = Readonly<{
  entity: Held
  behaviour: DroppedItemBehaviour
}>

export const splitDroppedItems = <Held extends Entity<MobBehaviour>>(
  entities: ReadonlyArray<Held>,
): Readonly<{ mobs: ReadonlyArray<Held>; drops: ReadonlyArray<DroppedItemEntity<Held>> }> => {
  const mobs: Array<Held> = []
  const drops: Array<DroppedItemEntity<Held>> = []
  for (const entity of entities) {
    if (isDroppedItemBehaviour(entity.behaviour)) drops.push({ entity, behaviour: entity.behaviour })
    else mobs.push(entity)
  }
  return { mobs, drops }
}

/** An item already in the owner keeps its motion; a new one starts at rest, so gravity takes it from there. */
export const mergeDroppedItems = (
  owner: DroppedItemOwnerSnapshot,
  dimension: Dimension,
  local: ReadonlyArray<DroppedItemEntity>,
): DroppedItemOwnerSnapshot => {
  const remaining = new Map(local.map((drop) => [drop.entity.id, drop]))
  const items: Array<DroppedItemRecord> = []
  const push = ({ entity, behaviour }: DroppedItemEntity, previous?: DroppedItemRecord): void => {
    items.push({
      velocity: AT_REST,
      ...previous,
      id: entity.id,
      feetPosition: entity.feetPosition,
      dimension,
      behaviour: { ...droppedItemBehaviourOf(behaviour), count: StackCount(behaviour.count) },
    })
  }
  for (const record of owner.items) {
    if (!isDropInDimension(record, dimension)) {
      items.push(record)
      continue
    }
    const drop = remaining.get(record.id)
    if (drop === undefined) continue
    remaining.delete(record.id)
    push(drop, record)
  }
  for (const drop of remaining.values()) push(drop)
  return { items }
}

/** A saved roster holds mobs and dropped items together; the owners hold them apart. */
export const ownersOfRoster = (roster: MobRoster): Readonly<{ entities: MobRoster; droppedItems: DroppedItemOwnerSnapshot }> => {
  const { mobs, drops } = splitDroppedItems(roster.entities)
  return {
    entities: { ...roster, entities: mobs },
    droppedItems: {
      items: drops.map(({ entity, behaviour }) => ({
        id: entity.id,
        feetPosition: entity.feetPosition,
        velocity: AT_REST,
        ...(entity.dimension === undefined ? {} : { dimension: entity.dimension }),
        behaviour: { ...droppedItemBehaviourOf(behaviour), count: StackCount(behaviour.count) },
      })),
    },
  }
}

export const rosterOfOwners = (
  entities: GameplayEntityRoster,
  droppedItems: DroppedItemOwnerSnapshot,
  playerDimension: Dimension,
): GameplayEntityRoster => ({
  ...entities,
  entities: [
    ...entities.entities,
    ...droppedItems.items.map((drop) => ({ ...entityOfDrop(drop), dimension: drop.dimension ?? playerDimension })),
  ],
})

export type ItemVelocity = Readonly<{ x: number; y: number; z: number }>

/** Puts one item into the world already moving, and answers the id the owner gave it. */
export const launchDroppedItem = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot' | 'commit'>,
  drop: DroppedItemSpawn & Readonly<{ at: Position; dimension: Dimension }>,
  velocity: ItemVelocity,
): Effect.Effect<
  Readonly<{ id: string }>,
  Schema.SchemaError | ReplicatedOwnerUnknown | DroppedItemSpawnError | WorldCommitCoordinatorError
> => Effect.gen(function* () {
  const before = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
  const { items } = yield* Effect.fromResult(appendDroppedItemSpawns(before.state, [drop], before.revision))
  const launched = items.slice(before.state.items.length).map((item) => ({ ...item, velocity }))
  const [first] = launched
  if (first === undefined) return yield* Effect.fail({ _tag: 'InvalidStack' } as const)
  yield* coordinator.commit({
    expectedRevision: before.revision,
    expectedDimensions: [],
    changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: { items: [...before.state.items, ...launched] } }],
  })
  return { id: first.id }
})
