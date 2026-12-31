import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { resolveTargetedBlock, targetedRightClickRoute, type BlockReach } from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'

/**
 * Whether the use button is aimed at a block that answers it (a screen or a bed).
 * Such a block comes before what the held bow or fishing rod does with the button.
 */
export const targetsInteractiveBlock = (
  chunkStore: Parameters<typeof resolveTargetedBlock>[0],
  targeting: Parameters<typeof resolveTargetedBlock>[1],
  pose: Parameters<typeof targetedRightClickRoute>[1],
  reach: BlockReach,
  allowDoor = true,
): Effect.Effect<
  boolean,
  | Effect.Error<ReturnType<typeof targetedRightClickRoute>>
  | Effect.Error<ReturnType<typeof resolveTargetedBlock>>
  | Effect.Error<ReturnType<ChunkStoreApi['getBlock']>>
> => Effect.gen(function* () {
  const route = yield* targetedRightClickRoute(chunkStore, pose, reach)
  if (route !== undefined && 'kind' in route) return allowDoor || route.kind !== 'door'
  // The brewing stand has no right-click route of its own.
  const target = yield* resolveTargetedBlock(chunkStore, targeting, reach)
  if (Option.isNone(target)) return false
  const { x, y, z } = target.value.position
  const reading = yield* chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
  return reading._tag === 'Block' && reading.block === Option.getOrThrow(blockIdOf('brewing_stand'))
})
