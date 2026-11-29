import { itemStack, maxStackCountForItem, type ItemStack } from '@nerima-games/mc-sim'
import { advanceWitherRuntime, damageRuntimeWither } from '@nerima-games/mc-server/shared'
import { advanceMiningProgress, bowCharge, bowDamage, bowDamageWithEnchantments, canFireBow, drainPlayerDamages, drainPlayerHeals, drainVillagerTradeResults, durabilityWearWithEnchantments, miningLootContextForItem, requestBlockBreak, requestMeleeAttack, requestPotatoHarvest, resolveBowHits, resolveFallDamage, resolveTargetedPrimaryAttack, type GameplayFrameState } from '@nerima-games/mx-gameplay'
import { advanceBowUse } from '../bow-use'
import { isDroppedItemPickupEligible } from '../dropped-item-pickup'
import { droppedItemMetadataFromBehaviour } from '../dropped-item-metadata'
import { projectEnchantedItem } from '../enchanted-item-state'
import { advanceEyeOfEnderRuntime, initialEyeOfEnderRuntimeState } from '../eye-of-ender-runtime'
import { advanceFootstepRuntime } from '../footstep-runtime'
import { observeBlockBreakCompletion, recordBlockBreakRequest } from '../mining-completion'
import { advanceProjectileRuntime, initialProjectileRuntimeState, launchRuntimeProjectile, recoverProjectile } from '../projectile-runtime'
import { isLegacyGameplayItemType } from '../entrypoints/host-items'
import { villagerTradeStatus } from '../entrypoints/host-workstations'
import type { MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import type { Effect, Result } from 'effect'

import type { H5aFrameInputResult, H5aMovementResult, H5aTickContext } from './h5a-context'
import type { MutableState } from '../mutable-state'

type EffectValue<T> = T extends Effect.Effect<infer A, infer _E, infer _R> ? A : never
type LegacyGameplayItemType = Exclude<ItemStack['item'], 'arrow' | 'bow'>
type WorldExplosionFailure =
  | import('effect').Brand.BrandError
  | Result.Result.Failure<ReturnType<typeof import('@nerima-games/mc-sim').planExplosion>>
  | import('@nerima-games/mc-kernel').BlockRegistryResolutionFailure
  | Effect.Error<ReturnType<import('@nerima-games/mc-kernel').WorldWritePort['Service']['applyBatch']>>
  | import('../owner-backed-services').OwnerBackedPlayerSyncError

export type H5bPostFrameInput = Readonly<{
  readonly frame: H5aFrameInputResult
  readonly movement: H5aMovementResult
  /** Fixed ticks run this session; dropped-item pickup eligibility counts these. */
  readonly ticksTotal: number
}>

export type H5bPostFrameResult = Readonly<{
  readonly deadAfterFrame: boolean
  readonly dimensionChanged: boolean
  readonly postFramePose: H5aMovementResult['poseBeforeFrame']
  readonly dimensionAfterFrame: H5aMovementResult['dimensionBeforeFrame']
  readonly bowAdvance: ReturnType<typeof import('../bow-use').advanceBowUse>
  readonly groundedAfterFrame: boolean
  readonly playerHeals: EffectValue<ReturnType<typeof import('@nerima-games/mx-gameplay').drainPlayerHeals>>
}>

export type H5bPostFrameContext = {
  readonly h5a: Omit<Pick<
    H5aTickContext,
    | 'world'
    | 'entityManager'
    | 'playerApi'
    | 'simState'
    | 'currentChunkContext'
    | 'currentChunkStore'
    | 'blockPosition'
    | 'blockTypeOfId'
    | 'gameplayState'
    | 'targeting'
    | 'multiplayer'
    | 'isCreativeMode'
    | 'survivalHunger'
    | 'playerIsDead'
    | 'setInventoryOpen'
    | 'markSessionDirty'
    | 'syncTouchControls'
    | 'droppedItemMetadata'
    | 'droppedItemMetadataKey'
    | 'isDroppedItemBehaviour'
    | 'resetPrimaryAttackGesture'
    | 'eyeLevelOffset'
    | 'furnaceStates'
    | 'pendingFurnaceAdvances'
  >, 'state' | 'droppedItemMetadata'> & {
    readonly droppedItemMetadata: Map<string, import('../dropped-item-metadata').DroppedItemMetadata>
    readonly canvas: Pick<HTMLCanvasElement, 'setAttribute'>
    readonly state: Pick<H5aTickContext['state'],
      | 'simulationElapsedSecs'
      | 'redstoneDirty'
      | 'inventoryOpen'
      | 'selectedHotbarIndex'
      | 'multiplayerHandshakeComplete'
      | 'nextItemUseRequestId'
      | 'swimmingState'
    >
  }
  readonly state: {
    readonly blockBreakCounters: MutableState<import('../mining-completion').BlockBreakCounters>
    readonly environmentalContactDamageState: MutableState<import('@nerima-games/mx-gameplay').EnvironmentalContactDamageState>
    readonly witherRuntimeState: MutableState<ReturnType<typeof import('@nerima-games/mc-server/shared').restoreWitherRuntime>>
    readonly projectileRuntimeState: MutableState<ReturnType<typeof import('../projectile-runtime').initialProjectileRuntimeState>>
    readonly eyeOfEnderRuntimeState: MutableState<ReturnType<typeof import('../eye-of-ender-runtime').initialEyeOfEnderRuntimeState>>
    readonly bowUseState: MutableState<import('../bow-use').BowUseState>
    readonly footstepRuntimeState: MutableState<ReturnType<typeof import('../footstep-runtime').initialFootstepRuntimeState>>
    readonly nextWitherCommand: MutableState<number>
    readonly nextEnderDragonCommand: MutableState<number>
    readonly nextMeleeAttackRequestId: MutableState<number>
    readonly miningProgress: MutableState<import('@nerima-games/mx-gameplay').MiningProgressState | null>
    readonly primaryAttackGestureConsumed: MutableState<boolean>
    readonly activeChestId: MutableState<string | undefined>
    readonly activeFurnaceKey: MutableState<string | undefined>
    readonly tradeStatus: MutableState<string>
  }
  readonly inventoryMode: () => string
  readonly activeVillagerId: () => string | undefined
  readonly sendVitalsCommand: (command: {
    readonly _tag: 'activity'
    readonly activity: 'attack' | 'mine' | 'swim' | 'walk' | 'jump'
    readonly amount: number
  }) => void
  readonly multiplayerEntities: ReadonlyMap<string, import('@nerima-games/mx-multiplayer').AuthoritativeEntityState>
  readonly dimensionContexts: Map<import('../session-persistence').SessionState['dimension'], import('../chunk-streaming').DimensionChunkContext>
  readonly pendingBlockBreakConfirmations: Array<{
    readonly dimension: import('../session-persistence').SessionState['dimension']
    readonly position: import('../session-persistence').SessionPosition
    readonly blockId: number
  }>
  readonly pendingMiningToolDamage: Array<{
    readonly dimension: import('../session-persistence').SessionState['dimension']
    readonly position: import('../session-persistence').SessionPosition
    readonly blockId: number
    readonly slotIndex: number
    readonly item: 'wooden_pickaxe' | 'stone_pickaxe' | 'iron_pickaxe' | 'diamond_pickaxe'
  }>
  readonly customNames: Map<string, string>
  readonly enchantedItems: Map<string, import('@nerima-games/mx-gameplay').EnchantedItem>
  readonly containerMetadataKey: (containerId: string, slot: number) => string
  readonly deleteContainerMetadata: (containerId: string) => void
  readonly containerIdAt: (dimension: import('../session-persistence').SessionState['dimension'], position: import('../session-persistence').SessionPosition) => string
  readonly furnaceKeyOf: (input: { readonly dimension: import('../session-persistence').SessionState['dimension']; readonly position: import('../session-persistence').SessionPosition }) => string
  readonly isDroppedItemPickupEligible: typeof import('../dropped-item-pickup').isDroppedItemPickupEligible
  readonly droppedItemMetadataFromBehaviour: typeof import('../dropped-item-metadata').droppedItemMetadataFromBehaviour
  readonly maxStackCountForItem: typeof import('@nerima-games/mc-sim').maxStackCountForItem
  readonly itemStack: typeof import('@nerima-games/mc-sim').itemStack
  readonly observeBlockBreakCompletion: typeof import('../mining-completion').observeBlockBreakCompletion
  readonly recordBlockBreakRequest: typeof import('../mining-completion').recordBlockBreakRequest
  readonly drainVillagerTradeResults: (state: GameplayFrameState) => Effect.Effect<ReadonlyArray<import('@nerima-games/mx-gameplay').VillagerTradeResult>>
  readonly drainPlayerDamages: typeof import('@nerima-games/mx-gameplay').drainPlayerDamages
  readonly drainPlayerHeals: typeof import('@nerima-games/mx-gameplay').drainPlayerHeals
  readonly villagerTradeStatus: (result: import('@nerima-games/mx-gameplay').VillagerTradeResult) => string
  readonly renderPlayerUi: () => void
  readonly renderTradeUi: () => void
  readonly enqueueMultiplayerPlayerMove: (nowSecs: MonotonicTimeSecs) => void
  readonly sendEntityCommand: import('../multiplayer-client').MultiplayerClientApi['sendEntityCommand']
  readonly applyPortalTravels: () => Effect.Effect<void,
    | import('@nerima-games/mc-sim').PlayerServiceInputError
    | import('../owner-backed-services').OwnerBackedPlayerWriteError
    | import('effect').Schema.SchemaError
    | import('@nerima-games/mc-kernel').WorldWriteChunkUnavailable
    | import('@nerima-games/mc-kernel').WorldWriteConflict
    | import('@nerima-games/mc-kernel').BlockRegistryResolutionFailure
    | import('@nerima-games/mc-worldgen').ChunkStoreError
    | import('@nerima-games/mc-kernel').WorldWriteInvalidBatch
  >
  readonly applyPlayerDamage: (
    damage: Parameters<H5aTickContext['world']['vitals']['damage']>[0],
    minimumHealthPoints?: import('@nerima-games/mc-kernel').EntityHealthPoints,
    mitigation?: import('../player-ui-runtime').PlayerDamageMitigation,
  ) => void
  readonly alignActiveDimension: (dimension: import('../session-persistence').SessionState['dimension']) => boolean
  readonly resetSimState: (physicsEnabled: boolean) => void
  readonly resolveFallDamage: typeof import('@nerima-games/mx-gameplay').resolveFallDamage
  readonly isStandingOnCell: (
    feetPosition: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>,
    x: number,
    y: number,
    z: number,
  ) => boolean
  readonly pressurePlateOccupancy: Map<string, {
    readonly dimension: import('../session-persistence').SessionState['dimension']
    readonly position: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>
    readonly occupied: boolean
  }>
  readonly environmentalContactsForPose: (
    pose: Readonly<{ readonly feetPosition: Readonly<{ readonly x: number; readonly y: number; readonly z: number }> }>,
  ) => ReadonlyArray<import('@nerima-games/mx-gameplay').EnvironmentalContact>
  readonly isGameplayBlockSolid: ReturnType<typeof import('@nerima-games/mx-gameplay').solidityFromStore>
  readonly applyWorldExplosion: (
    center: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>,
    radius: number,
    seed: number,
    destroysResistantBlocks: boolean,
  ) => Result.Result<void, WorldExplosionFailure>
  readonly resetBowUse: () => void
  readonly projectileHud: Pick<HTMLElement, 'textContent' | 'hidden'>
  readonly projectedInventoryEnchantedItem: (slotIndex: number) => import('@nerima-games/mx-gameplay').EnchantedItem | null
  readonly durabilityWearWithEnchantments: typeof import('@nerima-games/mx-gameplay').durabilityWearWithEnchantments
  readonly witherRevision: () => number
  readonly enderDragonRevision: () => number
  readonly endDragonPosition: () => Readonly<{ readonly x: number; readonly y: number; readonly z: number }>
  readonly inventoryMeleeDamage: (slotIndex: number) => number
  readonly requestIdFor: (scope: string, sequence: number) => string
  readonly canFireBow: typeof import('@nerima-games/mx-gameplay').canFireBow
  readonly bowCharge: typeof import('@nerima-games/mx-gameplay').bowCharge
  readonly bowDamage: typeof import('@nerima-games/mx-gameplay').bowDamage
  readonly bowDamageWithEnchantments: typeof import('@nerima-games/mx-gameplay').bowDamageWithEnchantments
  readonly advanceFootstepRuntime: typeof import('../footstep-runtime').advanceFootstepRuntime
  readonly audio: Pick<import('../audio-runtime').AudioRuntime, 'play'>
  readonly advanceWitherRuntime: typeof import('@nerima-games/mc-server/shared').advanceWitherRuntime
  readonly damageRuntimeWither: typeof import('@nerima-games/mc-server/shared').damageRuntimeWither
  readonly advanceProjectileRuntime: typeof import('../projectile-runtime').advanceProjectileRuntime
  readonly initialProjectileRuntimeState: typeof import('../projectile-runtime').initialProjectileRuntimeState
  readonly launchRuntimeProjectile: typeof import('../projectile-runtime').launchRuntimeProjectile
  readonly recoverProjectile: typeof import('../projectile-runtime').recoverProjectile
  readonly advanceEyeOfEnderRuntime: typeof import('../eye-of-ender-runtime').advanceEyeOfEnderRuntime
  readonly initialEyeOfEnderRuntimeState: typeof import('../eye-of-ender-runtime').initialEyeOfEnderRuntimeState
  readonly advanceBowUse: typeof import('../bow-use').advanceBowUse
  readonly resolveBowHits: typeof import('@nerima-games/mx-gameplay').resolveBowHits
  readonly resolveTargetedPrimaryAttack: typeof import('@nerima-games/mx-gameplay').resolveTargetedPrimaryAttack
  readonly advanceMiningProgress: typeof import('@nerima-games/mx-gameplay').advanceMiningProgress
  readonly isLegacyGameplayItemType: (item: ItemStack['item']) => item is LegacyGameplayItemType
  readonly projectEnchantedItem: typeof import('../enchanted-item-state').projectEnchantedItem
  readonly miningLootContextForItem: typeof import('@nerima-games/mx-gameplay').miningLootContextForItem
  readonly requestMeleeAttack: typeof import('@nerima-games/mx-gameplay').requestMeleeAttack
  readonly requestBlockBreak: typeof import('@nerima-games/mx-gameplay').requestBlockBreak
  readonly requestPotatoHarvest: typeof import('@nerima-games/mx-gameplay').requestPotatoHarvest
  readonly pendingItemUses: {
    readonly set: (
      requestId: string,
      pending: {
        readonly kind: 'harvest'
        readonly dimension: import('../session-persistence').SessionState['dimension']
        readonly position: import('../session-persistence').SessionPosition
      },
    ) => void
  }
  readonly spawnDroppedItems: typeof import('@nerima-games/mx-gameplay').spawnDroppedItems
}

export const createH5bOwnedState = (owners: {
  readonly input: ReturnType<typeof import('../entrypoints/host-input').createHostInputState>
  readonly wither: ReturnType<typeof import('../entrypoints/host-game-events').createHostWitherState>
  readonly dragon: ReturnType<typeof import('../entrypoints/host-game-events').createHostDragonState>
  readonly projectile: import('../projectile-runtime').HostProjectileState
  readonly eye: import('../eye-of-ender-runtime').HostEyeOfEnderState
}): Pick<H5bPostFrameContext['state'],
  'witherRuntimeState' | 'projectileRuntimeState' | 'eyeOfEnderRuntimeState' |
  'nextWitherCommand' | 'nextEnderDragonCommand' | 'miningProgress'
> => ({
  witherRuntimeState: owners.wither.runtime,
  projectileRuntimeState: owners.projectile.projectileRuntimeState,
  eyeOfEnderRuntimeState: owners.eye.eyeOfEnderRuntimeState,
  nextWitherCommand: owners.wither.nextCommand,
  nextEnderDragonCommand: owners.dragon.nextCommand,
  miningProgress: owners.input.miningProgress,
})

export const h5bCombatOperations: Pick<H5bPostFrameContext,
  'canFireBow' | 'bowCharge' | 'bowDamage' | 'bowDamageWithEnchantments' | 'advanceFootstepRuntime' | 'advanceWitherRuntime' | 'damageRuntimeWither' | 'advanceProjectileRuntime' | 'initialProjectileRuntimeState' | 'launchRuntimeProjectile' | 'recoverProjectile' | 'advanceEyeOfEnderRuntime' | 'initialEyeOfEnderRuntimeState' | 'advanceBowUse' | 'resolveBowHits' | 'resolveTargetedPrimaryAttack' | 'requestMeleeAttack' | 'resolveFallDamage'
> = {
  canFireBow,
  bowCharge,
  bowDamage,
  bowDamageWithEnchantments,
  advanceFootstepRuntime,
  advanceWitherRuntime,
  damageRuntimeWither,
  advanceProjectileRuntime,
  initialProjectileRuntimeState,
  launchRuntimeProjectile,
  recoverProjectile,
  advanceEyeOfEnderRuntime,
  initialEyeOfEnderRuntimeState,
  advanceBowUse,
  resolveBowHits,
  resolveTargetedPrimaryAttack,
  requestMeleeAttack,
  resolveFallDamage,
}

export const h5bMiningAndInventoryOperations: Pick<H5bPostFrameContext,
  'isDroppedItemPickupEligible' | 'droppedItemMetadataFromBehaviour' | 'maxStackCountForItem' | 'itemStack' | 'observeBlockBreakCompletion' | 'recordBlockBreakRequest' | 'drainVillagerTradeResults' | 'drainPlayerDamages' | 'drainPlayerHeals' | 'villagerTradeStatus' | 'durabilityWearWithEnchantments' | 'advanceMiningProgress' | 'isLegacyGameplayItemType' | 'projectEnchantedItem' | 'miningLootContextForItem' | 'requestBlockBreak' | 'requestPotatoHarvest'
> = {
  isDroppedItemPickupEligible,
  droppedItemMetadataFromBehaviour,
  maxStackCountForItem,
  itemStack,
  observeBlockBreakCompletion,
  recordBlockBreakRequest,
  drainVillagerTradeResults,
  drainPlayerDamages,
  drainPlayerHeals,
  villagerTradeStatus,
  durabilityWearWithEnchantments,
  advanceMiningProgress,
  isLegacyGameplayItemType,
  projectEnchantedItem,
  miningLootContextForItem,
  requestBlockBreak,
  requestPotatoHarvest,
}
