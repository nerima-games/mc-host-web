import { BlockId, type BlockType } from '@nerima-games/mc-kernel'
import type { PlayerStorage } from '@nerima-games/mc-sim'
import { requestPickBlock, type GameplayFrameState, type drainItemUseResults } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'

import { hostHeldSlotIndex } from '../held-tool-inventory'
import type { ItemMetadataStore } from '../item-metadata-store'

type Slots = PlayerStorage['inventory']['slots']
type ItemUseResult = Effect.Success<ReturnType<typeof drainItemUseResults>>[number]
type SlotMetadata = Pick<ItemMetadataStore, 'moveItemMetadata' | 'deleteItemMetadata'>

const HOTBAR_SIZE = 9
const HELD_METADATA_KEY = 'pick:held'

/** Carries names and enchantments along with the stacks a pick moved between slots. */
export const movePickedMetadata = (metadata: SlotMetadata, before: Slots, after: Slots): void => {
  // Counts also change under loot and eating in the same tick, so only the item in a slot says it moved.
  const changed = (index: number): boolean => before[index]?.item !== after[index]?.item
  const indices = after.map((_, index) => index)
  const targets = indices.filter((index) => index < HOTBAR_SIZE && after[index] !== undefined && changed(index))
  const main = indices.filter((index) => index >= HOTBAR_SIZE && changed(index))
  for (const target of targets) {
    const source = main.find((index) =>
      before[index]?.item === after[target]?.item && after[index]?.item === before[target]?.item)
    if (source === undefined) continue
    metadata.moveItemMetadata(String(target), HELD_METADATA_KEY)
    metadata.moveItemMetadata(String(source), String(target))
    metadata.moveItemMetadata(HELD_METADATA_KEY, String(source))
    return
  }
  const replaced = targets.find((index) => before[index] !== undefined)
  if (replaced === undefined) {
    for (const target of targets) metadata.deleteItemMetadata(String(target))
    return
  }
  const destination = main.find((index) => before[index] === undefined && after[index]?.item === before[replaced]?.item)
  if (destination === undefined) metadata.deleteItemMetadata(String(replaced))
  else metadata.moveItemMetadata(String(replaced), String(destination))
}

export type HostPickBlockContext = Readonly<{
  gameplayState: GameplayFrameState
  mode: 'creative' | 'survival'
  targetedBlock: () => Effect.Effect<Readonly<{ block: number }> | undefined, unknown>
  blockTypeOfId: (id: BlockId) => Result.Result<BlockType | undefined, unknown>
  slots: Effect.Effect<Slots>
  selectedHotbarIndex: () => number
  selectHotbarIndex: (index: number) => void
  metadata: SlotMetadata
  onPicked: () => void
}>

export type HostPickBlock = Readonly<{
  /** Queue a pick of the block under the crosshair, for the stages of this tick. */
  request: Effect.Effect<void>
  /**
   * Move the metadata of stacks the stages moved. Runs before the post-frame pickup and pruning, which
   * would otherwise merge into or clear a slot whose name has not followed its stack yet.
   */
  follow: Effect.Effect<void>
  /** Returns false for a result that does not answer a pick. */
  settle: (result: ItemUseResult) => Effect.Effect<boolean>
}>

export const createHostPickBlock = (context: HostPickBlockContext): HostPickBlock => {
  const pending = new Map<string, Slots>()
  let sequence = 0
  return {
    request: Effect.gen(function* () {
      const slotIndex = hostHeldSlotIndex(context.selectedHotbarIndex())
      const target = yield* context.targetedBlock()
      console.warn(`HW3DBG request slot=${String(slotIndex)} target=${JSON.stringify(target)}`)
      if (slotIndex === undefined || target === undefined) return
      const block = Result.getOrThrow(context.blockTypeOfId(BlockId(target.block)))
      if (block === undefined) return
      sequence += 1
      const requestId = `pick-block-${String(sequence)}`
      pending.set(requestId, yield* context.slots)
      yield* requestPickBlock(
        context.gameplayState,
        requestId,
        // The host only extends plain pistons, so every head it places is a normal one.
        block === 'piston_head' ? { block, pistonHeadType: 'normal' } : { block },
        { slotIndex, mode: context.mode },
      )
    }).pipe(Effect.orDie),
    follow: Effect.gen(function* () {
      for (const [requestId, before] of pending) {
        const after = yield* context.slots
        movePickedMetadata(context.metadata, before, after)
        pending.set(requestId, after)
      }
    }),
    settle: (result) => Effect.sync(() => {
      if (!pending.delete(result.requestId)) return false
      console.warn(`HW3DBG settle ${JSON.stringify(result)}`)
      if (!('action' in result) || result.action !== 'PickBlock' || !result.success) return true
      context.selectHotbarIndex(result.selectedSlot)
      context.onPicked()
      return true
    }),
  }
}
