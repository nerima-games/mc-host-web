import { itemStacksCanMerge, maxStackCountForStack, mergeItemStacks } from '@nerima-games/mc-kernel'
import {
  durabilityForItem,
  HOTBAR_SIZE,
  itemStack,
  maxStackCountForItem,
  type InventoryCarriedSlot,
  type ItemStack,
} from '@nerima-games/mc-sim'
import type { CreativeInventoryScreenActions } from '@nerima-games/mx-ui'
import { Effect, Result } from 'effect'

import type { OwnerBackedInventory } from './owner-backed-services'

const STACK_COUNT = 64
const HOTBAR_SLOTS = Array.from({ length: HOTBAR_SIZE }, (_, index) => index)
const SWAP_METADATA_KEY = 'creative:swap'

type CreativeInventoryContext = {
  readonly inventory: Pick<OwnerBackedInventory, 'getSlot' | 'setSlot'>
  readonly copyItemMetadata: (source: string, target: string) => void
  readonly deleteItemMetadata: (key: string) => void
  readonly getSelectedHotbarIndex: () => number
  readonly setSelectedHotbarIndex: (index: number) => void
  /** Runs one change to the player's items, then saves and draws it. */
  readonly commit: (change: Effect.Effect<void, unknown>) => void
}

const catalogStack = (item: ItemStack['item'], count: number): NonNullable<InventoryCarriedSlot> => ({
  ...Result.getOrThrow(itemStack(item, Math.min(count, maxStackCountForItem(item)))),
  durability: durabilityForItem(item) ?? undefined,
})

/** What the creative inventory screen does to the player's items. */
export const createCreativeInventoryActions = (
  context: CreativeInventoryContext,
): Required<Omit<CreativeInventoryScreenActions, 'onTabChange'>> => {
  const { commit, inventory } = context
  const swap = (source: number, target: number) => Effect.gen(function* () {
    const moved = yield* inventory.getSlot(source)
    const displaced = yield* inventory.getSlot(target)
    yield* inventory.setSlot(target, moved)
    yield* inventory.setSlot(source, displaced)
    context.copyItemMetadata(String(target), SWAP_METADATA_KEY)
    context.copyItemMetadata(String(source), String(target))
    context.copyItemMetadata(SWAP_METADATA_KEY, String(source))
    context.deleteItemMetadata(SWAP_METADATA_KEY)
  })
  const replace = (index: number, slot: InventoryCarriedSlot) => Effect.gen(function* () {
    yield* inventory.setSlot(index, slot)
    context.deleteItemMetadata(String(index))
  })
  const take = (item: ItemStack['item'], count: number) => Effect.gen(function* () {
    const incoming = Result.getOrThrow(itemStack(item, Math.min(count, maxStackCountForItem(item))))
    const slots = yield* Effect.forEach(HOTBAR_SLOTS, (index) => inventory.getSlot(index))
    for (const [index, held] of slots.entries()) {
      if (held === undefined || held.count >= maxStackCountForStack(held) || !itemStacksCanMerge(held, incoming)) continue
      yield* inventory.setSlot(index, Result.getOrThrow(mergeItemStacks(held, incoming)).merged)
      return
    }
    const empty = slots.indexOf(undefined)
    const target = empty === -1 ? context.getSelectedHotbarIndex() : empty
    const displaced = slots[target]
    if (displaced !== undefined && itemStacksCanMerge(displaced, incoming)) return
    yield* replace(target, catalogStack(item, count))
  })
  return {
    onTake: ({ itemId }) => commit(take(itemId, 1)),
    onTakeStack: ({ itemId }) => commit(take(itemId, STACK_COUNT)),
    onHotbarActivate: (index) => commit(Effect.sync(() => context.setSelectedHotbarIndex(index))),
    onDiscard: (source) => {
      if (source?.kind === 'catalog') return
      commit(Effect.suspend(() => replace(source === null ? context.getSelectedHotbarIndex() : source.index, undefined)))
    },
    onDropToHotbar: (source, index) => {
      if (source.kind === 'hotbar') {
        if (source.index !== index) commit(swap(source.index, index))
        return
      }
      commit(replace(index, catalogStack(source.operation.itemId, 1)))
    },
  }
}
