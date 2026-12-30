import { BLOCK_PROPERTY_DEFAULTS, BlockAxis, blockPosition, encodeBlockState, isEmpty, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { blockEnvironmentFromKernel, blockShapesAt, BlockLength, BlocksPerSecond, HalfHeight, type BlockIdAt, type BlockStateAt } from '@nerima-games/mc-physics'
import { makeSimFrameState, resetLandingImpact, type SimPhysicsConfig } from '@nerima-games/mc-sim'
import { PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH, solidityFromStore } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'

export const hostCollisionOptions = (currentChunkStore: DimensionChunkContext['chunkStore'], openBelowWorld: boolean): {
  readonly blockPropertiesAt: SimPhysicsConfig['resolve']['blockPropertiesAt']
  readonly blockIdAt: BlockIdAt
  readonly blockStateAt: BlockStateAt
} => {
  const blockPropertiesAt: SimPhysicsConfig['resolve']['blockPropertiesAt'] = (x, y, z) => {
    const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(x, y, z)))
    if (openBelowWorld && reading._tag === 'OutOfWorld' && y < 0) return Result.succeed(null)
    if (reading._tag !== 'Block') return Result.succeed(BLOCK_PROPERTY_DEFAULTS)
    if (isEmpty(reading.block)) return Result.succeed(null)
    return Result.map(resolvedBlockOfId(reading.block), (resolved) => resolved?.properties ?? null)
  }
  const blockIdAt: BlockIdAt = (x, y, z) => {
    const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(x, y, z)))
    return reading._tag === 'Block' ? reading.block : null
  }
  const blockStateAt: BlockStateAt = (x, y, z) => {
    const reading = Effect.runSync(currentChunkStore.getBlockWithState(blockPosition(x, y, z)))
    if (reading._tag !== 'Block' || isEmpty(reading.block)) return undefined
    return Result.getOrThrow(encodeBlockState(reading.block, reading.state ?? {}))
  }
  return { blockPropertiesAt, blockIdAt, blockStateAt }
}

export const hostBlockShapesAt = (store: DimensionChunkContext['chunkStore'], x: number, y: number, z: number): ReturnType<typeof blockShapesAt> => {
  return Result.flatMap(Result.all([BlockAxis.result(x), BlockAxis.result(y), BlockAxis.result(z)]), ([bx, by, bz]) => {
    const reading = Effect.runSync(store.getBlockWithState(blockPosition(bx, by, bz)))
    return blockShapesAt({
      blockPropertiesAt: () => {
        if (reading._tag !== 'Block') return Result.succeed(BLOCK_PROPERTY_DEFAULTS)
        if (isEmpty(reading.block)) return Result.succeed(null)
        return Result.map(resolvedBlockOfId(reading.block), (resolved) => resolved?.properties ?? null)
      },
      blockIdAt: () => reading._tag === 'Block' ? reading.block : null,
      blockStateAt: () => reading._tag === 'Block' && !isEmpty(reading.block)
        ? Result.getOrThrow(encodeBlockState(reading.block, reading.state ?? {}))
        : undefined,
    }, bx, by, bz)
  })
}

export const createHostPhysics = (
  currentChunkStore: DimensionChunkContext['chunkStore'],
  { stepHeight, walkSpeed, jumpSpeed, openBelowWorld }: {
    readonly stepHeight: number
    readonly walkSpeed: number
    readonly jumpSpeed: number
    /** Whether a body can leave through the bottom of the world. mc-server deals no void damage, so a multiplayer body would fall forever. */
    readonly openBelowWorld: boolean
  },
): { readonly isGameplayBlockSolid: ReturnType<typeof solidityFromStore>; readonly simPhysicsConfig: SimPhysicsConfig } => {
  const isGameplayBlockSolid = solidityFromStore(currentChunkStore)
  const { blockPropertiesAt, blockIdAt, blockStateAt } = hostCollisionOptions(currentChunkStore, openBelowWorld)
  // Surface, hazard and fluid sampling read loaded cells only; an unloaded cell
  // samples as air, while `blockPropertiesAt` above keeps it solid for collision.
  const simPhysicsConfig: SimPhysicsConfig = {
    resolve: {
      blockPropertiesAt,
      environment: blockEnvironmentFromKernel(blockIdAt),
      // Movement reads cobweb, soul sand, ice and fluids by block id, which the environment omits.
      blockIdAt,
      blockStateAt,
      halfWidth: BlockLength(PLAYER_HALF_WIDTH),
      halfHeight: HalfHeight(PLAYER_HALF_HEIGHT),
      stepHeight: BlockLength(stepHeight),
    },
    walkSpeed,
    jumpSpeed,
  }
  return { isGameplayBlockSolid, simPhysicsConfig }
}

export const resetHostSimState = (context: {
  readonly resetBowUse: () => void
  readonly resetEnvironmentalContactDamage: () => void
  readonly resetVoidDamage: () => void
  readonly resetSuffocationDamage: () => void
  readonly pendingMiningToolDamage: Pick<Array<unknown>, 'splice'>
  readonly pendingBlockBreakConfirmations: Pick<Array<unknown>, 'splice'>
  readonly simState: Effect.Success<typeof makeSimFrameState>
  readonly simPhysicsConfig: SimPhysicsConfig
}, physicsEnabled: boolean): void => {
  context.resetBowUse()
  context.resetEnvironmentalContactDamage()
  context.resetVoidDamage()
  context.resetSuffocationDamage()
  context.pendingMiningToolDamage.splice(0)
  context.pendingBlockBreakConfirmations.splice(0)
  Effect.runSync(Ref.set(context.simState.resolvedFeetPosition, Option.none()))
  Effect.runSync(Ref.set(context.simState.movementIntent, { forward: 0, strafe: 0 }))
  Effect.runSync(Ref.set(context.simState.jumpIntent, false))
  Effect.runSync(Ref.set(context.simState.velocity, { x: BlocksPerSecond(0), y: BlocksPerSecond(0), z: BlocksPerSecond(0) }))
  Effect.runSync(Ref.set(context.simState.isGrounded, false))
  Effect.runSync(resetLandingImpact(context.simState))
  Effect.runSync(
    Ref.set(
      context.simState.physicsConfig,
      physicsEnabled ? Option.some(context.simPhysicsConfig) : Option.none(),
    ),
  )
}
