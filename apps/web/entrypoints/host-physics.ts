import { BLOCK_PROPERTY_DEFAULTS, blockPosition, isEmpty, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { blockEnvironmentFromKernel, BlockLength, BlocksPerSecond, HalfHeight, type BlockIdAt } from '@nerima-games/mc-physics'
import { makeSimFrameState, resetLandingImpact, type SimPhysicsConfig } from '@nerima-games/mc-sim'
import { PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH, solidityFromStore } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'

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
  // mc-physics 0.2.1 replaced ResolveOptions.isBlockSolid (a boolean predicate)
  // with blockPropertiesAt (the kernel's BlockProperties or null), and
  // resolve-shapes.ts reads exactly one field off it for collision,
  // `properties.collisionShape` — so returning the block's REAL resolved
  // properties (not a synthetic default) is what turns on per-shape collision
  // (cactus inset, slabs, the pressure-plate box) without touching mc-physics
  // itself. An unloaded chunk and the space above the height limit read as
  // SOLID, as in solidityFromStore (air there lets a player walk off a chunk
  // edge and fall forever — see mx-gameplay's in-memory-world docstring). Below
  // the world is open, so that a body reaches the void. The solid readings are
  // BLOCK_PROPERTY_DEFAULTS, kernel's "ordinary opaque solid cube"
  // (collisionShape: 'full') — exactly the box the pre-migration code used
  // for every solid cell. A loaded, non-air block resolves to its own
  // registry row via resolvedBlockOfId, the same accessor mc-physics's own
  // kernel-world.ts adapter uses.
  const blockPropertiesAt: SimPhysicsConfig['resolve']['blockPropertiesAt'] = (blockX, blockY, blockZ) => {
    const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(blockX, blockY, blockZ)))
    if (openBelowWorld && reading._tag === 'OutOfWorld' && blockY < 0) return Result.succeed(null)
    if (reading._tag !== 'Block') return Result.succeed(BLOCK_PROPERTY_DEFAULTS)
    if (isEmpty(reading.block)) return Result.succeed(null)
    return Result.map(resolvedBlockOfId(reading.block), (resolved) => resolved?.properties ?? null)
  }
  // Surface, hazard and fluid sampling read loaded cells only; an unloaded cell
  // samples as air, while `blockPropertiesAt` above keeps it solid for collision.
  const blockIdAt: BlockIdAt = (blockX, blockY, blockZ) => {
    const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(blockX, blockY, blockZ)))
    return reading._tag === 'Block' ? reading.block : null
  }
  const simPhysicsConfig: SimPhysicsConfig = {
    resolve: {
      blockPropertiesAt,
      environment: blockEnvironmentFromKernel(blockIdAt),
      // Movement reads cobweb, soul sand, ice and fluids by block id, which the environment omits.
      blockIdAt,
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
