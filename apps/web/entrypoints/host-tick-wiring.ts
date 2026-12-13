import { itemStack, maxStackCountForItem } from '@nerima-games/mc-sim'
import { advanceWitherRuntime, damageRuntimeWither } from '@nerima-games/mc-server/shared'
import { advanceMiningProgress, bowCharge, bowDamage, bowDamageWithEnchantments, canFireBow, drainPlayerDamages, drainPlayerHeals, drainVillagerTradeResults, durabilityWearWithEnchantments, miningLootContextForItem, requestBlockBreak, requestMeleeAttack, requestPotatoHarvest, resolveBowHits, resolveFallDamage, resolveTargetedPrimaryAttack } from '@nerima-games/mx-gameplay'
import { advanceBowUse } from '../bow-use'
import { isDroppedItemPickupEligible } from '../dropped-item-pickup'
import { droppedItemMetadataFromBehaviour } from '../dropped-item-metadata'
import { projectEnchantedItem } from '../enchanted-item-state'
import { advanceEyeOfEnderRuntime, initialEyeOfEnderRuntimeState } from '../eye-of-ender-runtime'
import { advanceFootstepRuntime } from '../footstep-runtime'
import { observeBlockBreakCompletion, recordBlockBreakRequest } from '../mining-completion'
import { advanceProjectileRuntime, initialProjectileRuntimeState, launchRuntimeProjectile, recoverProjectile } from '../projectile-runtime'
import { isLegacyGameplayItemType } from './host-items'
import { villagerTradeStatus } from './host-workstations'
import type { H5aTickContext } from '../tick/h5a-context'
import type { H5bPostFrameContext } from '../tick/h5b-context'
import type { H5cTickContext } from '../tick/h5c-context'

export const createH5aOwnedState = (owners: {
  readonly input: ReturnType<typeof import('./host-input').createHostInputState>
  readonly dialogs: ReturnType<typeof import('./host-workstations').createHostDialogState>
  readonly frame: import('./host-frame').HostFrameState
  readonly redstone: import('./host-redstone').HostRedstoneState
  readonly inventory: ReturnType<typeof import('./host-workstations').createHostInventoryInteractionState>
  readonly vehicle: import('./host-vehicles').HostVehicleState
  readonly swimming: import('../player-swimming-runtime').HostSwimmingState
  readonly fishing: import('./host-fishing').HostFishingState
}): Pick<H5aTickContext['state'],
  'touchLookState' | 'previousSecs' | 'redstoneDirty' | 'inventoryOpen' | 'tradeOpen' | 'brewingOpen' |
  'selectedHotbarIndex' | 'vehicleControls' | 'nativeInputQueue' | 'swimmingState' | 'fishingSession' | 'fishingWater'
> => ({
  touchLookState: owners.input.touchLook,
  previousSecs: owners.frame.previousSecs,
  redstoneDirty: owners.redstone.redstoneDirty,
  inventoryOpen: owners.dialogs.inventoryOpen,
  tradeOpen: owners.dialogs.tradeOpen,
  brewingOpen: owners.dialogs.brewingOpen,
  selectedHotbarIndex: owners.inventory.selectedHotbarIndex,
  vehicleControls: owners.vehicle.vehicleControls,
  nativeInputQueue: owners.input.nativeInputQueue,
  swimmingState: owners.swimming.swimmingState,
  fishingSession: owners.fishing.fishingSession,
  fishingWater: owners.fishing.fishingWater,
})

export const createH5bOwnedState = (owners: {
  readonly input: ReturnType<typeof import('./host-input').createHostInputState>
  readonly wither: ReturnType<typeof import('./host-game-events').createHostWitherState>
  readonly dragon: ReturnType<typeof import('./host-game-events').createHostDragonState>
  readonly projectile: import('../projectile-runtime').HostProjectileState
  readonly eye: import('../eye-of-ender-runtime').HostEyeOfEnderState
}): Pick<H5bPostFrameContext['state'],
  'witherRuntimeState' | 'projectileRuntimeState' | 'eyeOfEnderRuntimeState' |
  'nextWitherCommand' | 'nextEnderDragonCommand' | 'miningProgress' | 'lastMeleeHitAtSecs'
> => ({
  witherRuntimeState: owners.wither.runtime,
  projectileRuntimeState: owners.projectile.projectileRuntimeState,
  eyeOfEnderRuntimeState: owners.eye.eyeOfEnderRuntimeState,
  nextWitherCommand: owners.wither.nextCommand,
  nextEnderDragonCommand: owners.dragon.nextCommand,
  miningProgress: owners.input.miningProgress,
  lastMeleeHitAtSecs: owners.input.lastMeleeHitAtSecs,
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

export const createH5cOwnedState = (owners: {
  readonly frame: import('./host-frame').HostFrameState
  readonly fishing: import('./host-fishing').HostFishingState
  readonly vehicle: import('./host-vehicles').HostVehicleState
  readonly sleep: import('../sleep-runtime').HostSleepState
  readonly end: ReturnType<typeof import('./host-game-events').createHostEndPortalState>
}): Pick<H5cTickContext['state'],
  'framesTotal' | 'renderedCaptionSignature' | 'nextFishingRoll' | 'mountedVehicleId' |
  'sleepRuntimeState' | 'respawnLocation' | 'dragonEggRewarded' | 'exitPortalMaterialized'
> => ({
  framesTotal: owners.frame.framesTotal,
  renderedCaptionSignature: owners.frame.renderedCaptionSignature,
  nextFishingRoll: owners.fishing.nextFishingRoll,
  mountedVehicleId: owners.vehicle.mountedVehicleId,
  sleepRuntimeState: owners.sleep.sleepRuntimeState,
  respawnLocation: owners.sleep.respawnLocation,
  dragonEggRewarded: owners.end.dragonEggRewarded,
  exitPortalMaterialized: owners.end.exitPortalMaterialized,
})
