import { PositionAxis, position } from '@nerima-games/mc-kernel'
import { advanceBrewing, BrewingServiceStateSchema, emptyBrewingState, type BrewingServiceApi, type BrewingServiceError, type BrewingState, type WorldCommitCoordinatorApi, WorldCommitCoordinator } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, GAMEPLAY_BREWING_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'

import { withDroppedItemComponents } from './dropped-item-metadata'
import { enchantmentsOf } from './enchanted-item-state'
import type { SessionPosition } from './session-persistence'

export type BrewingStand = Readonly<{ dimension: Dimension; position: SessionPosition; state: BrewingState }>
export type PersistedBrewingStands = Readonly<{ stands: ReadonlyArray<BrewingStand>; unplaced?: BrewingState }>

export const brewingStateIsEmpty = (state: BrewingState): boolean =>
  state.bottles.every((bottle) => bottle === undefined)
  && state.ingredient === undefined && state.fuel === undefined
  && state.fuelCharges === 0 && state.brewProgressSecs === 0

const keyOf = (dimension: Dimension, position: SessionPosition): string =>
  JSON.stringify([dimension, position.x, position.y, position.z])

export type BrewingStands = Readonly<{
  bind: (dimension: Dimension, position: SessionPosition, service: BrewingServiceApi, coordinator: WorldCommitCoordinatorApi) => Effect.Effect<void, BrewingServiceError | Error>
  snapshot: (service: BrewingServiceApi, coordinator: WorldCommitCoordinatorApi) => Effect.Effect<PersistedBrewingStands, BrewingServiceError | Error>
  advance: (seconds: number) => 'continuous' | 'discrete' | undefined
  isBound: (dimension: Dimension, position: SessionPosition) => boolean
  stored: (dimension: Dimension, position: SessionPosition) => BrewingState | undefined
  finishBreak: (dimension: Dimension, position: SessionPosition) => void
  isBroken: () => boolean
  drainBroken: (coordinator: WorldCommitCoordinatorApi, tick: number, pending?: boolean) => Effect.Effect<boolean, unknown>
}>

export const makeBrewingStands = (initial: PersistedBrewingStands = { stands: [] }): BrewingStands => {
  const stands = new Map(initial.stands.map((stand) => [keyOf(stand.dimension, stand.position), stand]))
  let unplaced = initial.unplaced
  let bound: Omit<BrewingStand, 'state'> | undefined
  let broken = false

  const bind = (dimension: Dimension, position: SessionPosition, service: BrewingServiceApi, coordinator: WorldCommitCoordinatorApi) => Effect.gen(function* () {
    if (broken) return yield* Effect.fail(new Error('The broken brewing stand has pending operations'))
    const key = keyOf(dimension, position)
    if (bound !== undefined && keyOf(bound.dimension, bound.position) === key) return
    const old = bound === undefined ? undefined : yield* service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))
    const saved = stands.get(key)
    const useUnplaced = saved === undefined && unplaced !== undefined
    const next = saved?.state ?? unplaced ?? Result.getOrThrow(emptyBrewingState())
    yield* service.restore(next).pipe(Effect.provideService(WorldCommitCoordinator, coordinator))
    if (bound !== undefined && old !== undefined) {
      const oldKey = keyOf(bound.dimension, bound.position)
      if (brewingStateIsEmpty(old)) stands.delete(oldKey)
      else stands.set(oldKey, { ...bound, state: old })
    }
    stands.delete(key)
    if (useUnplaced) unplaced = undefined
    bound = { dimension, position: { ...position } }
  })

  const snapshot = (service: BrewingServiceApi, coordinator: WorldCommitCoordinatorApi) => Effect.gen(function* () {
    const all = [...stands.values()]
    if (bound !== undefined) {
      const state = yield* service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))
      if (broken && !brewingStateIsEmpty(state)) return yield* Effect.fail(new Error('The broken brewing stand has unsettled contents'))
      if (!brewingStateIsEmpty(state)) all.push({ ...bound, state })
    }
    return { stands: all, ...(unplaced === undefined ? {} : { unplaced }) } satisfies PersistedBrewingStands
  })

  const advance = (seconds: number) => {
    let changed: 'continuous' | 'discrete' | undefined
    for (const [key, stand] of stands) {
      const before = stand.state
      if (!(before.brewProgressSecs > 0 || (before.ingredient !== undefined && before.fuelCharges > 0 && before.bottles.some((bottle) => bottle !== undefined)))) continue
      const outcome = Result.getOrThrow(advanceBrewing(before, seconds))
      if (outcome.brewed > 0 || outcome.state.fuelCharges !== before.fuelCharges) changed = 'discrete'
      else if (outcome.state.brewProgressSecs !== before.brewProgressSecs && changed === undefined) changed = 'continuous'
      if (brewingStateIsEmpty(outcome.state)) stands.delete(key)
      else stands.set(key, { ...stand, state: outcome.state })
    }
    return changed
  }

  const isBound = (dimension: Dimension, position: SessionPosition): boolean =>
    bound !== undefined && keyOf(bound.dimension, bound.position) === keyOf(dimension, position)
  const stored = (dimension: Dimension, position: SessionPosition): BrewingState | undefined =>
    stands.get(keyOf(dimension, position))?.state
  const finishBreak = (dimension: Dimension, position: SessionPosition) => {
    stands.delete(keyOf(dimension, position))
    if (isBound(dimension, position)) broken = true
  }
  const drainBroken = (coordinator: WorldCommitCoordinatorApi, tick: number, pending = false) => Effect.gen(function* () {
    if (!broken || bound === undefined) return false
    const brewing = yield* coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
    if (pending && brewingStateIsEmpty(brewing.state)) return false
    const drops = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    if (brewing.revision !== drops.revision) return false
    const next = yield* Effect.fromResult(appendDroppedItemSpawns(drops.state, brewingDrops(bound.dimension, bound.position, brewing.state, tick), drops.revision))
    yield* coordinator.commit({
      expectedRevision: drops.revision,
      expectedDimensions: [],
      changes: [
        { ownerId: GAMEPLAY_BREWING_OWNER_ID, state: Result.getOrThrow(emptyBrewingState()) },
        { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: next },
      ],
    })
    if (!pending) {
      broken = false
      bound = undefined
    }
    return true
  })

  return { bind, snapshot, advance, isBound, stored, finishBreak, isBroken: () => broken, drainBroken }
}

export const brewingDrops = (dimension: Dimension, at: SessionPosition, state: BrewingState, tick: number): Parameters<typeof appendDroppedItemSpawns>[1] => {
  const positionAt = position(PositionAxis(at.x + 0.5), PositionAxis(at.y + 0.5), PositionAxis(at.z + 0.5))
  return [...state.bottles, state.ingredient, state.fuel]
    .filter((stack) => stack !== undefined)
    .map((stack) => {
      const enchantments = enchantmentsOf(stack)
      return {
        ...withDroppedItemComponents(stack), at: positionAt, dimension, eligibleFromFrame: tick + 1,
        ...(stack.components.customName === undefined ? {} : { customName: stack.components.customName }),
        ...(enchantments.length === 0 ? {} : { enchantments }),
      }
    })
}
