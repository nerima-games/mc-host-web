import { BlockAxis, blockPosition, type ItemStack } from '@nerima-games/mc-kernel'
import type { PlayerStorage } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  isAnimalFood,
  requestAnimalItemUse,
  requestBoneMeal,
  resolveTargetedBlock,
  resolveTargetedPrimaryAttack,
  type drainItemUseResults,
  type GameplayFrameState,
  type GameplayTargetingSnapshotContext,
} from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'

import { blockReachFor } from '../block-reach'
import { isFoodItem } from './eating'

type Slots = PlayerStorage['inventory']['slots']
type ItemUseResult = Effect.Success<ReturnType<typeof drainItemUseResults>>[number]

export type HostHeldItemUseContext = Readonly<{
  gameplayState: GameplayFrameState
  mode: 'creative' | 'survival'
  store: ChunkStoreApi
  targeting: GameplayTargetingSnapshotContext
  entities: Effect.Effect<ReadonlyArray<Readonly<{ id: string; kind: Kind }>>>
  slots: Effect.Effect<Slots>
  deleteItemMetadata: (key: string) => void
  startEating: (slotIndex: number, item: ItemStack['item']) => void
  onApplied: () => void
}>

export type HostHeldItemUse = Readonly<{
  /** True when the crosshair is on an animal the held item acts on, which spends the click. */
  useOnAnimal: (slotIndex: number) => Effect.Effect<boolean>
  /** True when the crosshair is on a block, which spends the click. */
  useBoneMeal: Effect.Effect<boolean>
  /** Returns false for a result that does not answer a use queued here. */
  settle: (result: ItemUseResult) => Effect.Effect<boolean>
}>

type Kind = Parameters<typeof isAnimalFood>[0]

export const animalUseOf = (kind: Kind, item: ItemStack['item']): 'FeedAnimal' | 'ShearAnimal' | undefined => {
  if (item === 'shears') return kind === 'sheep' ? 'ShearAnimal' : undefined
  return isAnimalFood(kind, item) ? 'FeedAnimal' : undefined
}

/** The slots a use emptied, whose names and enchantments must not stick to the next stack. */
export const emptiedSlots = (before: Slots, after: Slots): ReadonlyArray<number> =>
  before.flatMap((stack, index) => stack !== undefined && after[index] === undefined ? [index] : [])

type Pending = Readonly<{ before: Slots; meal?: Readonly<{ slotIndex: number; item: ItemStack['item'] }> }>

export const createHostHeldItemUse = (context: HostHeldItemUseContext): HostHeldItemUse => {
  const pending = new Map<string, Pending>()
  const blockReach = blockReachFor(context.mode === 'creative')
  let sequence = 0
  const nextRequestId = (): string => {
    sequence += 1
    return `held-item-use-${String(sequence)}`
  }
  return {
    useOnAnimal: (slotIndex) => Effect.gen(function* () {
      const before = yield* context.slots
      const item = before[slotIndex]?.item
      if (item === undefined) return false
      const aimed = yield* resolveTargetedPrimaryAttack(context.store, context.targeting, { blockReach })
      if (aimed._tag !== 'Melee') return false
      const kind = (yield* context.entities).find((entity) => entity.id === aimed.target.id)?.kind
      if (kind === undefined) return false
      const action = animalUseOf(kind, item)
      if (action === undefined) return false
      const requestId = nextRequestId()
      pending.set(requestId, isFoodItem(item) ? { before, meal: { slotIndex, item } } : { before })
      yield* requestAnimalItemUse(context.gameplayState, action, requestId, aimed.target.id, { slotIndex, mode: context.mode })
      return true
    }).pipe(Effect.orDie),
    useBoneMeal: Effect.gen(function* () {
      const target = yield* resolveTargetedBlock(context.store, context.targeting, blockReach)
      if (Option.isNone(target)) return false
      const { x, y, z } = target.value.position
      const requestId = nextRequestId()
      pending.set(requestId, { before: yield* context.slots })
      yield* requestBoneMeal(context.gameplayState, requestId, blockPosition(BlockAxis(Number(x)), BlockAxis(Number(y)), BlockAxis(Number(z))))
      return true
    }).pipe(Effect.orDie),
    settle: (result) => Effect.gen(function* () {
      const use = pending.get(result.requestId)
      if (use === undefined) return false
      pending.delete(result.requestId)
      if (!result.success) {
        // An animal that will not take food now leaves the click to eating it.
        if (use.meal !== undefined) context.startEating(use.meal.slotIndex, use.meal.item)
        return true
      }
      for (const index of emptiedSlots(use.before, yield* context.slots)) context.deleteItemMetadata(String(index))
      context.onApplied()
      return true
    }),
  }
}
