import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import type { RedstoneWorldRuntimeService } from '@nerima-games/mx-redstone'
import { Effect } from 'effect'
import { isRedstoneConductor } from '../redstone-conductivity'

/** One dimension's circuit sync, answering which blocks conduct from that dimension's store. */
export const conductingRedstoneRuntime = (
  redstoneRuntime: RedstoneWorldRuntimeService,
  chunkStore: Pick<ChunkStoreApi, 'getBlock'>,
): Pick<RedstoneWorldRuntimeService, 'syncSnapshot'> => ({
  syncSnapshot: (snapshot) => redstoneRuntime.syncSnapshot(snapshot, {
    // Read on every query: placing or breaking a plain block does not resync the circuit.
    isRedstoneConductiveAt: (position) => {
      const reading = Effect.runSync(chunkStore.getBlock(position))
      return reading._tag === 'Block' && isRedstoneConductor(reading.block)
    },
  }),
})
