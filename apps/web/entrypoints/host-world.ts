import type { OwnerBackedInventory } from '../owner-backed-services'
import { BlockAxis, blockPosition, PositionAxis, position as worldPosition, type WorldWriteBatch } from '@nerima-games/mc-kernel'
import { Effect, Result, type Brand } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import type { BedRespawnLocation } from '../sleep-runtime'
import type { SessionState } from '../session-persistence'
import type { makeHostWorldWrite } from '../world-write-port'

export const createHostBlockWriter = (
  hostWorldWrite: Effect.Success<ReturnType<typeof makeHostWorldWrite>>,
  dimensionIds: Record<SessionState['dimension'], WorldWriteBatch['dimension']>,
): PlayerUiRuntimeContext['writeBlocks'] => {
  // The one host write path into the world: each call is one port batch, and
  // both revisions are read right before applyBatch. Callers submit unique
  // positions (the port rejects duplicates as WorldWriteInvalidBatch). A
  // WorldWriteConflict is returned, not retried: a retry would read the new
  // revisions and overwrite the write that caused the conflict.
  return (dimension, edits) =>
    Effect.gen(function* () {
      const { coordinator, port } = hostWorldWrite
      yield* port.applyBatch({
        world: coordinator.worldId,
        expectedWorldRevision: yield* coordinator.revision,
        dimension: dimensionIds[dimension],
        expectedDimensionRevision: yield* coordinator.dimensionRevision(dimension),
        edits,
      })
    })
}

export const restoreHostRespawnLocation = (
  restoredRespawn: NonNullable<SessionState['workstations']>['respawn'] | undefined,
): Result.Result<BedRespawnLocation | null, Brand.BrandError> => {
  // The session stores plain coordinates; a respawn point needs finite
  // position axes and an integral bed cell, and a failed check fails the boot.
  return restoredRespawn == null
    ? Result.succeed(null)
    : Result.gen(function* () {
        const position = worldPosition(
          yield* PositionAxis.result(restoredRespawn.position.x),
          yield* PositionAxis.result(restoredRespawn.position.y),
          yield* PositionAxis.result(restoredRespawn.position.z),
        )
        const bedPosition = blockPosition(
          yield* BlockAxis.result(Math.floor(position.x)),
          yield* BlockAxis.result(Math.floor(position.y) - 1),
          yield* BlockAxis.result(Math.floor(position.z)),
        )
        return { dimension: 'overworld', position, bedPosition }
      })
}

// Gameplay stages keep one stable service reference while every operation is
// dispatched to the currently active dimension's backing store.
export const createActiveChunkStore = <T extends DimensionChunkContext['chunkStore']>(
  initial: T,
  getCurrent: () => DimensionChunkContext,
): T => new Proxy(initial, {
  get: (_target, property) => Reflect.get(getCurrent().chunkStore, property),
})

export const addHostCreativeStartingItems = async (inventory: Pick<OwnerBackedInventory, 'add'>): Promise<void> => {
  await Effect.runPromise(inventory.add('redstone_dust', 16))
  await Effect.runPromise(inventory.add('lever', 4))
  await Effect.runPromise(inventory.add('redstone_lamp', 8))
  await Effect.runPromise(inventory.add('piston', 4))
}

export const readHostBlockAt = (
  store: DimensionChunkContext['chunkStore'],
  position: Parameters<PlayerUiRuntimeContext['readBlockAt']>[0],
): ReturnType<PlayerUiRuntimeContext['readBlockAt']> => Effect.map(store.getBlock(position), (reading) =>
  reading._tag === 'Block'
    ? { _tag: 'Block', block: reading.block }
    : { _tag: 'Unavailable' })
