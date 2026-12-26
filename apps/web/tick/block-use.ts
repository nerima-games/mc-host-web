import { BlockAxis, blockIdOf, blockPosition, type BlockPosition, type Dimension } from '@nerima-games/mc-kernel'
import {
  isBlockStateUse,
  requestBlockStateRule,
  requestBlockUse,
  resolveBlockUse,
  resolveTargetedBlock,
  type BlockReach,
  type GameplayFrameState,
} from '@nerima-games/mx-gameplay'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option } from 'effect'

const STONE_BUTTON = Option.getOrThrow(blockIdOf('stone_button'))

export type AimedBlockUse = {
  readonly gameplayState: GameplayFrameState
  readonly chunkStore: ChunkStoreApi
  readonly targeting: Parameters<typeof resolveTargetedBlock>[1]
  readonly reach: BlockReach
  readonly dimension: Dimension
  readonly nextRequestId: () => string
  /** Told of a lever request, because the host owns which levers are on. */
  readonly expectLever: (requestId: string, position: BlockPosition) => void
  readonly pressButton: (position: BlockPosition) => Effect.Effect<void>
}

/** Uses the lever, button, door, repeater or comparator the player aims at, whatever the hand holds; `false` when the aim finds none. */
export const useAimedBlock = (
  context: AimedBlockUse,
): Effect.Effect<boolean, Effect.Error<ReturnType<typeof resolveTargetedBlock>>> => Effect.gen(function* () {
  const target = yield* resolveTargetedBlock(context.chunkStore, context.targeting, context.reach)
  if (Option.isNone(target)) return false
  const { x, y, z } = target.value.position
  const position = blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
  const reading = yield* context.chunkStore.getBlock(position)
  if (reading._tag === 'Block' && reading.block === STONE_BUTTON) {
    yield* context.pressButton(position)
    return true
  }
  const use = resolveBlockUse(position, reading)
  if (use._tag === 'ToggleLever') {
    const requestId = context.nextRequestId()
    yield* requestBlockUse(context.gameplayState, requestId, position)
    context.expectLever(requestId, position)
    return true
  }
  if (!isBlockStateUse(use)) return false
  yield* requestBlockStateRule(context.gameplayState, context.dimension, {
    requestId: context.nextRequestId(),
    position,
    operation: { _tag: use._tag },
  })
  return true
})
