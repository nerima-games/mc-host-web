import type { BlockPosition } from '@nerima-games/mc-kernel'
import { maxStackCountForItem, type ItemStack } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  ContainerItemCountSchema,
  MaxStackSizeSchema,
  type RedstoneComponentSnapshot,
} from '@nerima-games/mx-redstone'
import { Effect, Equal, Schema } from 'effect'

/** What a part reads from the world around it, which changes without the circuit being rebuilt. */
export type WatchedReading = Pick<RedstoneComponentSnapshot, 'observedBlock' | 'containerSlots'>

export type WatchFailure = Effect.Error<ReturnType<ChunkStoreApi['getBlockWithState']>>

/** Nothing for a cell that is not loaded or is outside the world: the observer then keeps quiet instead of firing. */
export const observedBlockAt = (
  chunkStore: Pick<ChunkStoreApi, 'getBlockWithState'>,
  position: BlockPosition,
): Effect.Effect<WatchedReading, WatchFailure> => Effect.map(chunkStore.getBlockWithState(position), (reading) =>
  reading._tag !== 'Block' ? {} : {
    observedBlock: reading.state === undefined
      ? String(reading.block)
      : `${String(reading.block)}:${JSON.stringify(reading.state)}`,
  })

export const containerSlotsOf = (
  container: { readonly slots: ReadonlyArray<ItemStack | null> } | null,
): WatchedReading => container === null ? {} : {
  containerSlots: container.slots.map((slot) => ({
    count: Schema.decodeUnknownSync(ContainerItemCountSchema)(slot?.count ?? 0),
    maxStack: Schema.decodeUnknownSync(MaxStackSizeSchema)(slot === null ? 64 : maxStackCountForItem(slot.item)),
  })),
}

export type SyncedPart = {
  readonly component: RedstoneComponentSnapshot
  readonly read?: Effect.Effect<WatchedReading, WatchFailure>
}

/** The parts with every changed reading replaced, or `undefined` when no reading changed. */
export const rereadParts = (
  parts: ReadonlyArray<SyncedPart>,
): Effect.Effect<ReadonlyArray<SyncedPart> | undefined, WatchFailure> => Effect.gen(function* () {
  const changed = new Map<SyncedPart, SyncedPart>()
  for (const part of parts) {
    if (part.read === undefined) continue
    const { observedBlock, containerSlots, ...rest } = part.component
    const reading = yield* part.read
    if (observedBlock === reading.observedBlock && Equal.equals(containerSlots, reading.containerSlots)) continue
    changed.set(part, { component: { ...rest, ...reading }, read: part.read })
  }
  return changed.size === 0 ? undefined : parts.map((part) => changed.get(part) ?? part)
})
