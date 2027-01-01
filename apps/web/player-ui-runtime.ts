import { blockReachFor, END_PORTAL_FRAME_SEARCH_DISTANCE } from './block-reach'
import type { BlockReading } from './block-reading'
import { endPortalClearance } from './end-portal-clearance'
import { itemDisplayNameOptionsFor } from './item-icons'
import { type MutableState } from './mutable-state'
import type { PlayerInventoryScreen } from './player-inventory-screen'
import { recipeBookOf } from './recipe-book'
import { recipeShortages } from './recipe-shortages'
import { planRecipePlacement } from './recipe-placement'
import { Brand, Effect, Option, Result, Schema } from 'effect'
import { SoundCueId } from '@nerima-games/mc-audio'
import {
  BlockAxis,
  BlockId,
  blockIdOf,
  blockPosition,
  blockPositionKeyOf,
  blockPositionOfPosition,
  blockTypeOfId,
  chunkCoordOfBlock,
  getDisplayName,
  storedEnchantmentsComponent,
  position,
  PositionAxis,
  RecipeGridDimension,
  type BlockPosition,
  type BlockRegistryResolutionFailure,
  type ChunkCoord,
  type CoordinateConversionFailure,
  type ItemType,
  type Position,
  type RecipeTable,
  type WorldWriteBlockEdit,
  type WorldWritePort,
} from '@nerima-games/mc-kernel'
import { chunkKeyOf } from '@nerima-games/mc-render'
import {
  detectCompletedEndPortal,
  END_PORTAL_BLOCK,
  END_PORTAL_FRAME_OFFSETS,
  endArrivalDescriptor,
  endPortalCenterForStronghold,
  nearestStrongholdSite,
  NoiseSeed,
  type BlockStateCodecFailure,
  type ChunkStoreApi,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import {
  emptyFurnaceState,
  EntityHealthPoints,
  ExperienceLevel,
  VANILLA_FUEL_RULES,
  matchSmeltingRecipe,
  type FurnaceState,
  type ContainerTransferRequest,
  type ContainerTransferResult,
  type ExplosionBlockPosition,
  type ExplosionPlan,
  type ExplosionValidationFailure,
  type ItemStack,
  itemStack,
  maxStackCountForItem,
  type ContainerKind,
  type PlayerStorage,
  type ItemStackFailure,
  type PlayerStorageFailure,
  type Slot,
  type Vitals as PlayerVitals,
  explosionBlockOf,
  planExplosion,
  equipmentDefinitionFor,
  HOTBAR_SIZE,
  INVENTORY_SLOT_COUNT,
  type StorageLocation,
  totalExperienceAtLevel,
  targetBlockFromPlayerPose,
} from '@nerima-games/mc-sim'
import {
  applyEnchantmentOffer,
  fishingPhase,
  meleeDamageForItem,
  meleeDamageWithEnchantments,
  EYE_LEVEL_OFFSET,
  armorDamageWithEnchantments,
  armorPointsForEquipment,
  armorToughnessForEquipment,
  armorDurabilityWearFromPreMitigationDamage,
  durabilityWearWithEnchantments,
  isBucketCollectTarget,
  ValidatedStatusEffectStateSchema,
  type EnchantedItem,
  type FishingSession,
  type Damage as PlayerDamage,
  type drainEndPortalTravels,
  type PortalSettlementFailure,
  type ValidatedStatusEffectState,
} from '@nerima-games/mx-gameplay'
import {
  anvilViewModel,
  chestStorageCloseIntent,
  chestStorageMachineViewModel,
  chestStorageSlotClickIntent,
  chestStorageViewModel,
  createAnvilScreen,
  createChestStorageContainerView,
  createChestStorageMachineView,
  createCraftingTableView,
  createEnchantingTableScreen,
  createFurnaceScreen,
  enchantingTableViewModel,
  furnaceViewModel,
  focusTargetForElement,
  moveFocusTarget,
  inventoryActionTarget,
  type InventoryAction,
  type InventoryActionTarget,
  type InventoryDragTarget,
  type EnchantingScreenOffer,
  type EnchantingTableSnapshot,
  type EquipmentSlotId,
  type FurnaceSnapshot,
  type ChestStorageSlotTarget,
  type ChestStorageViewModel,
  type FurnaceSlotId,
  type InventoryInteractionTarget,
  type RecipePlacementOperation,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import type { ContainerMachineStatus } from './container-machine-status'
import type { CreativeInventoryScreen } from './creative-inventory-screen'
import { chestStorageSlotCount } from './redstone-container-runtime'
import { appliedEnchantmentsText, enchantingTableOffers, type TableOffer } from './enchanting-offers'
import { containerScreenOf, enchantingScreenOffer, furnaceReadings, machineReadings, screenIndex } from './work-screen-models'
import type { NetworkMessage } from '@nerima-games/mx-multiplayer'
import type { MultiplayerInventorySelection, WithoutAuthority } from './multiplayer-client'
import { inventoryScreenModel, withChestBooks, withStoredEnchantments } from './stored-enchantments'
import { planAnvilOperation, spendExperienceLevels } from '@nerima-games/mc-server/shared'
import { announceInventoryTransition } from './audio-runtime'
import {
  clickSlot,
  contentAt,
  metadataKeyOf,
  quickMoveSteps,
  swapWithHotbar,
  withContentAt,
  withCount,
  type HeldItem,
  type SlotContent,
} from './slot-moves'
import { createSlotCommandSteps, type SlotCommandStep, type SlotCommandSteps } from './slot-command-steps'
import { returnWorkstationItems } from './workstation-items'
import { craftInputs, craftingGrid } from './crafting-inputs'
import { clickWorkstationSlot } from './workstation-clicks'
import { anvilOutput, planWorkstationAnvil } from './workstation-anvil'
import { enchantedItemOf, enchantmentsOf, projectEnchantedItem, sameEnchantments, withEnchantments } from './enchanted-item-state'
import { furnaceExperience } from './furnace-runtime'
import { damageAfterStatusEffects, isHostDealtDamage } from './damage-status-effects'
import {
  resetTouchLook,
  touchControlsPresentation,
  type TouchLookControllerState,
  type TouchLookResetReason,
} from './touch-input'
import {
  initialPlayerSwimmingRuntimeState,
  MAX_SWIMMING_OXYGEN_SECS,
  type PlayerSwimmingRuntimeState,
} from './player-swimming-runtime'
import type { HostNotifications } from './entrypoints/host-notifications'
import { recoverTravel } from './entrypoints/host-travel-recovery'
import { launchRuntimeEyeOfEnder, type EyeOfEnderRuntimeState } from './eye-of-ender-runtime'
import type { DimensionChunkContext } from './chunk-streaming'
import type { PersistedEndPortalFrameState, SessionPosition, SessionState } from './session-persistence'
import {
  createInventoryInteraction,
  type InventoryInteractionController,
  type InventoryInteractionError,
  type InventoryInteractionInventory,
} from './inventory-interaction'
import type {
  OwnerBackedInventory,
  OwnerBackedInventorySyncError,
  OwnerBackedInventoryWriteError,
  OwnerBackedPlayerSyncError,
  OwnerBackedPlayerWriteError,
  UpdatePlayerStorage,
} from './owner-backed-services'

type FailureOf<R> = R extends Result.Result<unknown, infer E> ? E : never
type BlockTargetFailure = FailureOf<ReturnType<typeof targetBlockFromPlayerPose>>
type ChunkLoadFailure = Effect.Error<ReturnType<DimensionChunkContext['chunkStore']['load']>>
type WorldWriteFailure = Effect.Error<ReturnType<WorldWritePort['Service']['applyBatch']>>
export type EndArrivalFailure = ChunkLoadFailure | WorldWriteFailure | OwnerBackedPlayerWriteError | BlockRegistryResolutionFailure
type BlockReadingFailure = Brand.BrandError | BlockRegistryResolutionFailure
type TargetedBlockFailure = BlockTargetFailure | CoordinateConversionFailure | OwnerBackedPlayerSyncError
type BucketTargetFailure = TargetedBlockFailure | BlockStateCodecFailure
type FishingEnvironmentFailure = CoordinateConversionFailure | BlockReadingFailure
type EndFeatureFailure =
  | Brand.BrandError
  | CoordinateConversionFailure
  | TargetedBlockFailure
  | EndArrivalFailure
  | ItemStackFailure
  | PlayerStorageFailure
  | OwnerBackedInventoryWriteError
type WorldExplosionFailure =
  | Brand.BrandError
  | ExplosionValidationFailure
  | BlockRegistryResolutionFailure
  | WorldWriteFailure
  | PortalSettlementFailure
  | OwnerBackedPlayerSyncError

// The kernel vocabulary always registers 'air', so the registry lookup cannot be empty.
const AIR_BLOCK = Option.getOrThrow(blockIdOf('air'))
const PLAYER_HURT_CUE = SoundCueId('playerHurt')
const NO_MINIMUM_HEALTH = EntityHealthPoints(0)

// Integer block axes are finite, so every block cell is also a valid continuous position.
const positionOfBlock = (cell: BlockPosition): Position =>
  position(PositionAxis(cell.x), PositionAxis(cell.y), PositionAxis(cell.z))

const blockCellOf = (
  cell: { readonly x: number; readonly y: number; readonly z: number },
): Result.Result<BlockPosition, Brand.BrandError> => Result.gen(function* () {
  return blockPosition(
    yield* BlockAxis.result(cell.x),
    yield* BlockAxis.result(cell.y),
    yield* BlockAxis.result(cell.z),
  )
})

// On the arrival platform, clear of the exit portal that fills its middle after the dragon dies.
const BESIDE_EXIT_PORTAL_POSITION = position(PositionAxis(2.5), PositionAxis(65), PositionAxis(0.5))
const isExitPortalCell = (cell: BlockPosition): boolean => Math.abs(cell.x) <= 1 && Math.abs(cell.z) <= 1

const isFrameCell = (
  center: BlockPosition,
  offset: (typeof END_PORTAL_FRAME_OFFSETS)[number],
  cell: BlockPosition,
): boolean =>
  center.x + offset.dx === cell.x && center.y === cell.y && center.z + offset.dz === cell.z

const blockTypeOfReading = (block: number) => Result.flatMap(BlockId.result(block), blockTypeOfId)

// The WorldWritePort rejects a batch that edits one position twice. A later edit
// replaces an earlier one, as it did when the cells were written one at a time.
const uniqueEdits = (edits: ReadonlyArray<WorldWriteBlockEdit>): ReadonlyArray<WorldWriteBlockEdit> =>
  [...new Map(edits.map((edit) => [blockPositionKeyOf(edit.position), edit])).values()]


export type InventoryMode = 'player' | 'creative' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'

type InventoryPresentation = {
  readonly label: string
  readonly width: number
  readonly height: number
}

type ContainerSnapshot = {
  readonly kind: ContainerKind
  readonly slots: ReadonlyArray<(ItemStack & {
    readonly durability?: { readonly current: number; readonly max: number } | null
  }) | null>
}


type TargetedBlock = {
  readonly position: Position
  readonly adjacentPosition: Position
  readonly block: number
}

type TargetedCell = { readonly target: TargetedBlock; readonly cell: BlockPosition }

type FishingEnvironment = {
  readonly hasWater: boolean
  readonly hasSkyAccess: boolean
  readonly isRaining: boolean
  readonly isOpenWater: boolean
}

type InventoryRemoval = { readonly _tag: 'Removed'; readonly removed: number } | { readonly _tag: 'Unavailable' }
type InventoryRemoveFailure = Effect.Error<ReturnType<OwnerBackedInventory['removeAt']>>
type InventoryAddFailure = Effect.Error<ReturnType<OwnerBackedInventory['add']>>

export type PlayerUiRuntimeContext = {
  /**
   * Runs `work` at the next frame boundary. The DOM listeners installed here
   * read and write the world, so they hand everything after the event's own
   * synchronous needs (`preventDefault`, drag data) to it.
   */
  readonly deferToFrameBoundary: (work: () => void) => void
  readonly document: Document
  readonly window: Pick<Window, 'requestAnimationFrame'>
  readonly canvas: HTMLCanvasElement
  readonly inventoryParent: HTMLElement
  readonly touchControlsParent: HTMLElement
  readonly swimmingHud: HTMLElement
  readonly documentBody: Pick<HTMLElement, 'setAttribute'>
  readonly touchAvailable: boolean
  readonly getLanguage: () => UiLanguage
  readonly isOverlayOpen: () => boolean
  readonly inventoryPresentations: Readonly<Record<InventoryMode, InventoryPresentation>>
  readonly inventoryView: PlayerInventoryScreen
  readonly creativeView: CreativeInventoryScreen
  readonly craftingTableView: ReturnType<typeof createCraftingTableView>
  readonly furnaceView: ReturnType<typeof createFurnaceScreen>
  /** Attaches the view of one screen to the inventory root and detaches every other one. */
  readonly mountScreen: (screen: InventoryMode | 'machine') => void
  readonly chestView: ReturnType<typeof createChestStorageContainerView>
  readonly machineView: ReturnType<typeof createChestStorageMachineView>
  readonly containerMachineStatus: Pick<ContainerMachineStatus, 'hopper' | 'dispensedItem' | 'forgetDispensed'>
  readonly anvilView: ReturnType<typeof createAnvilScreen>
  readonly enchantingView: ReturnType<typeof createEnchantingTableScreen>
  readonly inventoryService: InventoryInteractionInventory
  /** The recipes this session crafts with. */
  readonly recipeTable: RecipeTable
  readonly worldInventory: Pick<
    OwnerBackedInventory,
    | 'removeAt' | 'equipmentSnapshot' | 'damageAt' | 'equipFromInventory' | 'unequipToInventory' | 'restoreStorage'
    | 'extractContainerItem' | 'containerStorageSnapshot' | 'restoreContainerStorage'
  >
  readonly inventoryStorageSnapshot: Effect.Effect<PlayerStorage, OwnerBackedInventorySyncError>
  readonly updatePlayerStorage: UpdatePlayerStorage
  readonly getPlayerPose: () => Effect.Effect<Parameters<typeof targetBlockFromPlayerPose>[0], OwnerBackedPlayerSyncError>
  readonly getPlayerDimension: () => Effect.Effect<Dimension, OwnerBackedPlayerSyncError>
  readonly restorePlayerForDimension: (
    pose: Parameters<typeof targetBlockFromPlayerPose>[0],
    dimension: Dimension,
  ) => Effect.Effect<void, OwnerBackedPlayerWriteError>
  readonly respawnFeetPosition: () => Result.Result<Position, BlockRegistryResolutionFailure>
  readonly notify: HostNotifications['push']
  readonly getOrCreateDimensionChunkContext: (dimension: Dimension) => DimensionChunkContext
  readonly readBlockAt: (position: BlockPosition) => Effect.Effect<BlockReading>
  readonly readBlockWithStateAt: ChunkStoreApi['getBlockWithState']
  readonly getEntitiesForExplosion: () => Parameters<typeof planExplosion>[0]['entities']
  readonly setBlockEffect: (position: BlockPosition, block: BlockId) => Effect.Effect<void, WorldWriteFailure>
  readonly writeBlocks: (
    dimension: Dimension,
    edits: ReadonlyArray<WorldWriteBlockEdit>,
  ) => Effect.Effect<void, WorldWriteFailure>
  /**
   * Extinguishes the nether portals that lost a block at `removed`. Runs after the write that removed them,
   * and only in single player: a server's portal is one block without a frame, which this rule would put out.
   */
  readonly settleNetherPortals: (
    dimension: Dimension,
    removed: ReadonlyArray<BlockPosition>,
  ) => Effect.Effect<void, PortalSettlementFailure>
  readonly resolveExplosionEffects: (effects: ExplosionPlan['entityEffects']) => void
  readonly getActiveSeed: () => number
  readonly endPortalFrames: Map<string, PersistedEndPortalFrameState>
  readonly endPortalFrameKey: (position: SessionPosition) => string
  readonly getEndPortalComplete: () => boolean
  readonly setEndPortalComplete: (complete: boolean) => void
  readonly getExitPortalMaterialized: () => boolean
  readonly drainEndPortalTravels: () => ReturnType<typeof drainEndPortalTravels>
  readonly getEyeOfEnderRuntimeState: () => EyeOfEnderRuntimeState
  readonly setEyeOfEnderRuntimeState: (state: EyeOfEnderRuntimeState) => void
  readonly getNextEyeOfEnderBreaks: () => boolean | undefined
  readonly setNextEyeOfEnderBreaks: (breaks: boolean | undefined) => void
  readonly sendEndProgressCommand: (
    command:
      | { readonly _tag: 'ThrowEyeOfEnderCommand' }
      | { readonly _tag: 'InsertEyeIntoEndPortalFrameCommand'; readonly frame: Position },
  ) => boolean
  readonly alignActiveDimension: (dimension: Dimension) => void
  readonly queueEndAudio: (event: 'exitPortal' | 'portalActivate' | 'frameInsert' | 'eyeThrow', at: Position) => void
  readonly customNames: Map<string, string>
  readonly audio: Parameters<typeof announceInventoryTransition>[0]
  readonly playEnchantCueAtPlayer: () => void
  readonly getMultiplayer: () => boolean
  readonly getPlayerHealthPoints: () => number
  /** Health as of the last vitals operation, read without the commit permit so a DOM handler can run it. */
  readonly getSyncedPlayerHealthPoints: () => number
  readonly getVitalsDamageSnapshot: () => PlayerVitals
  readonly applyVitalsDamage: (damage: PlayerDamage) => void
  readonly restoreVitalsDamage: (vitals: PlayerVitals) => void
  readonly getStatusEffects: () => ValidatedStatusEffectState
  readonly setStatusEffects: (state: ValidatedStatusEffectState) => void
  readonly isCreativeMode: boolean
  readonly queuePlayerDamage: (amount: number, minimumHealthPoints: number) => void
  readonly handleLocalPlayerDeath: () => void
  readonly setSwimmingState: (state: PlayerSwimmingRuntimeState) => void
  readonly resetSimState: (physicsEnabled: boolean) => void
  readonly getBowInteractionLocked: () => boolean
  readonly getPaused: () => boolean
  readonly touchLookState: MutableState<TouchLookControllerState>
  readonly clearHeldInput: () => void
  readonly getSwimmingState: () => PlayerSwimmingRuntimeState
  readonly getFishingSession: () => FishingSession | undefined
  readonly setFishingResultState: (result: string) => void
  readonly inventoryOpen: MutableState<boolean>
  readonly getInventoryMode: () => InventoryMode
  readonly setInventoryMode: (mode: InventoryMode) => void
  readonly getActiveChestId: () => string | undefined
  readonly setActiveChestId: (id: string | undefined) => void
  readonly setChestSelected: (target: ChestStorageSlotTarget | undefined) => void
  readonly setChestFocus: (target: ChestStorageSlotTarget) => void
  readonly setChestStatus: (status: string) => void
  readonly setCloseChestOnFacilityIdle: (close: boolean) => void
  readonly setInventoryFocus: (target: InventoryInteractionTarget) => void
  readonly setFurnaceFocus: (slot: FurnaceSlotId) => void
  readonly setFurnaceStatus: (status: string) => void
  readonly setAnvilName: (name: string) => void
  readonly setAnvilStatus: (status: string) => void
  readonly setEnchantingStatus: (status: string) => void
  readonly getSelectedHotbarIndex: () => number
  readonly getEquipmentActionStatus: () => string
  readonly setEquipmentActionStatus: (status: string) => void
  readonly getInventoryDragSource: () => InventoryDragTarget | undefined
  readonly setInventoryDragSource: (source: InventoryDragTarget | undefined) => void
  readonly getMultiplayerInventorySelection: () => MultiplayerInventorySelection | null
  readonly setMultiplayerInventorySelection: (selection: MultiplayerInventorySelection | null) => void
  readonly hasPendingCrafting: () => boolean
  readonly sendInventoryCommand: (
    action: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action'],
  ) => boolean
  readonly requestCrafting: () => void
  readonly requestAnvil: () => boolean
  readonly requestEnchanting: (slot: 0 | 1 | 2) => boolean
  readonly moveItemMetadata: (source: string, destination: string) => void
  readonly equipmentMetadataKey: (slot: EquipmentSlotId) => string
  readonly setEnchantmentSeed: (seed: number) => void
  readonly getVitalsSnapshot: () => { readonly totalExperience: number }
  readonly getInventorySnapshot: () => Effect.Effect<
    { readonly slots: ReadonlyArray<ItemStack | undefined> },
    OwnerBackedInventorySyncError
  >
  readonly restoreVitalsAtExperience: (totalExperience: number) => Result.Result<void, Brand.BrandError>
  readonly renderHud: (storage: PlayerStorage, durabilityBySlot: ReadonlyMap<number, number>) => void
  readonly getTotalExperience: () => number
  readonly getExperienceLevel: () => number
  readonly getEnchantmentSeed: () => number
  readonly getEnchantingTable: () => { readonly at: { readonly x: number; readonly y: number; readonly z: number }; readonly bookshelfCount: number } | undefined
  readonly getAnvilName: () => string
  readonly getAnvilStatus: () => string
  readonly getEnchantingStatus: () => string
  readonly getChestSelected: () => ChestStorageSlotTarget | undefined
  readonly getChestFocus: () => ChestStorageSlotTarget
  readonly getChestStatus: () => string
  readonly getFurnaceFocus: () => FurnaceSlotId
  readonly getFurnaceStatus: () => string
  readonly getInventoryFocus: () => InventoryInteractionTarget
  readonly getActiveChestContainer: (containerId: string) => ContainerSnapshot | null
  readonly transferContainerItem: (request: ContainerTransferRequest) => ContainerTransferResult
  readonly containerMetadataKey: (containerId: string, slot: number) => string
  readonly sameItemMetadata: (left: string, right: string) => boolean
  readonly copyItemMetadata: (source: string, destination: string) => void
  readonly deleteItemMetadata: (key: string) => void
  readonly getActiveFurnaceState: () => FurnaceState | undefined
  readonly getActiveFurnaceKey: () => string | undefined
  readonly removeInventoryAt: (
    slot: number,
    item: ItemStack['item'],
    count: number,
  ) => Effect.Effect<InventoryRemoval, InventoryRemoveFailure>
  readonly addInventoryItem: (item: ItemStack['item'], count: number) => Effect.Effect<number, InventoryAddFailure>
  readonly updateActiveFurnaceState: (state: FurnaceState) => boolean
  readonly sendFacilityCommand: (
    command: WithoutAuthority<Extract<NetworkMessage, { readonly _tag: 'ContainerCommand' | 'FurnaceCommand' }>>,
  ) => boolean
  readonly closeTrade: () => void
  readonly tradeOpen: MutableState<boolean>
  readonly closeBrewing: () => void
  readonly brewingOpen: MutableState<boolean>
  readonly resetPrimaryAttackGesture: () => void
  readonly clearMultiplayerInventorySelection: () => void
  readonly markSessionDirty: () => void
  readonly getDirtyGeneration: () => number
  readonly setDirtyGeneration: (generation: number) => void
  readonly getSavedGeneration: () => number
  readonly getDebounceTimer: () => number | undefined
  readonly setDebounceTimer: (timer: number | undefined) => void
  readonly scheduleDebounce: (callback: () => void, delayMs: number) => number
  readonly clearDebounce: (timer: number) => void
  readonly saveSession: () => Promise<void>
  readonly saveHistory?: Pick<import('./qa-t1-history').T1History, 'startSave' | 'linkSave' | 'endSave'>
  readonly automaticSave: (flush: () => void) => void
  readonly saveDebounceMs: number
  readonly renderCrosshair: () => void
}

export type PlayerUiRuntime = {
  readonly placeRecipe: (operation: RecipePlacementOperation) => void
  readonly snapshotWorkstationItems: () => SessionState['workstationItems']
  readonly restoreWorkstationItems: (items: SessionState['workstationItems']) => boolean
  readonly inventoryInteraction: InventoryInteractionController
  readonly setInventoryOpen: (open: boolean, mode?: InventoryMode) => void
  readonly projectedInventoryEnchantedItem: (slotIndex: number) => EnchantedItem | null
  readonly inventoryMeleeDamage: (slotIndex: number) => number
  readonly playerIsDead: () => boolean
  readonly coordinateKey: (x: number, y: number, z: number) => string
  readonly interactionStatus: () => string
  readonly syncTouchControls: () => void
  readonly resetTouchInput: (reason: TouchLookResetReason) => void
  readonly presentSwimmingState: () => void
  readonly setFishingResult: (result: string) => void
  readonly renderPlayerUi: () => void
  readonly targetedBlock: () => Effect.Effect<TargetedBlock | undefined, TargetedBlockFailure>
  readonly bucketTargetedBlock: () => Effect.Effect<TargetedBlock | undefined, BucketTargetFailure>
  readonly fishingEnvironmentAt: (
    position: Position,
    isRaining: boolean,
  ) => Effect.Effect<FishingEnvironment, FishingEnvironmentFailure>
  readonly furnaceTargetOf: (source: EventTarget | null) => FurnaceSlotId | undefined
  readonly chestTargetOf: (source: EventTarget | null) => ChestStorageSlotTarget | undefined
  readonly sameChestTarget: (left: ChestStorageSlotTarget, right: ChestStorageSlotTarget) => boolean
  readonly activateChestSlot: (target: ChestStorageSlotTarget, button?: 'left' | 'right') => void
  readonly activateFurnaceSlot: (slot: FurnaceSlotId) => void
  readonly targetOf: (source: EventTarget | null) => InventoryInteractionTarget | undefined
  readonly focusRenderedTarget: () => void
  readonly activateInventoryTarget: (target: InventoryInteractionTarget, button?: 'left' | 'right') => void
  readonly dispatchInventoryAction: (action: InventoryAction) => void
  readonly installInventoryListeners: () => () => void
  readonly stopPendingSaves: () => void
  /** A number key pressed while the pointer is over a slot of the open screen. */
  readonly swapHoveredWithHotbar: (hotbarIndex: number) => Effect.Effect<void>
  /** Takes what the drop key throws from the slot under the pointer. In multiplayer the server drops it. */
  readonly takeHoveredItem: (request: 'one' | 'stack') => Effect.Effect<HeldItem | undefined>
  readonly slotCommandSettled: SlotCommandSteps['settled']
  /** Takes the cursor stacks that found no room in the inventory when a screen closed. */
  readonly takeOverflow: () => ReadonlyArray<HeldItem>
  readonly applyEndPortalTravels: () => Effect.Effect<void, EndArrivalFailure>
  readonly useEndFeature: () => Effect.Effect<boolean, EndFeatureFailure>
  readonly applyPlayerDamage: (
    damage: PlayerDamage,
    minimumHealthPoints?: EntityHealthPoints,
    mitigation?: PlayerDamageMitigation,
  ) => number | void
  readonly applyWorldExplosion: (
    center: Readonly<{ x: number; y: number; z: number }>,
    radius: number,
    seed: number,
    destroysResistantBlocks: boolean,
    blockCenter?: Readonly<{ x: number; y: number; z: number }>,
  ) => Result.Result<void, WorldExplosionFailure>
  readonly requestFlush: (trigger?: import('./qa-t1-history').SaveTrigger) => Promise<void>
  readonly requestBackgroundFlush: (trigger?: import('./qa-t1-history').SaveTrigger) => void
  readonly flushDirty: () => void
  readonly markSessionDirty: (change?: 'continuous') => void
}

/**
 * How much of the armour work a damage has had when it reaches `applyPlayerDamage`.
 *
 * - `unmitigated`: damage the host itself raises (falls, lava and cactus, drowning, wither
 *   melee, QA fixtures). The host reduces it by armour, wears the armour and subtracts it.
 * - `mitigated`: armour was already applied, but vitals were not changed.
 * - `applied`: gameplay also applied damage to vitals (fire and hostile contact, explosion).
 *   The host presents feedback or queues multiplayer damage.
 */
export type PlayerDamageMitigation = 'unmitigated' | 'mitigated' | 'applied'

/** Java's one wearable with `damage_on_hurt: false`; only gliding wears it. */
const UNWORN_BY_HITS: ItemType = 'elytra'

const HOTBAR_INDICES = Array.from({ length: HOTBAR_SIZE }, (_, index) => index)
const MAIN_INDICES = Array.from({ length: INVENTORY_SLOT_COUNT - HOTBAR_SIZE }, (_, index) => HOTBAR_SIZE + index)

export const createPlayerUiRuntime = (
  context: PlayerUiRuntimeContext,
): PlayerUiRuntime => {
  let carriedCustomName: string | undefined
  let overflow: ReadonlyArray<HeldItem> = []
  let workstationInputs: [HeldItem | undefined, HeldItem | undefined] = [undefined, undefined]
  let craftingInputs: Array<HeldItem | undefined> = Array.from({ length: 4 }, () => undefined)
  let displayedBookshelves: number | undefined
  const setWorkstationInput = (index: 0 | 1, item: HeldItem | undefined, syncName = true): void => {
    workstationInputs[index] = item
    if (syncName && index === 0 && context.getInventoryMode() === 'anvil') context.setAnvilName(item?.name ?? '')
  }
  let hoveredTarget: InventoryActionTarget | undefined
  let hoveredChestTarget: ChestStorageSlotTarget | undefined
  let hoveredFurnaceSlot: FurnaceSlotId | undefined
  let chestDragSource: ChestStorageSlotTarget | undefined
  let furnaceDragSource: { kind: 'furnace'; slot: FurnaceSlotId } | { kind: 'inventory'; target: InventoryInteractionTarget } | undefined
  let hoveredWorkstationSlot: 0 | 1 | undefined
  let workstationDragSource: { kind: 'input'; index: 0 | 1 } | { kind: 'inventory'; index: number } | undefined
  /** How much of the selected storage stack the next click moves. */
  let chestSelectedCount = Number.POSITIVE_INFINITY
  const inventoryInteraction = createInventoryInteraction(context.inventoryService, {
    canInventoryClick: ({ slotIndex, slotBefore, carriedBefore }) =>
      carriedBefore === undefined || slotBefore === undefined || carriedBefore.item !== slotBefore.item
      || context.customNames.get(String(slotIndex)) === carriedCustomName,
    consumeCraftingGrid: true,
    onCrafted: () => context.markSessionDirty(),
    onInventoryChanged: () => context.markSessionDirty(),
    onInventoryReset: () => {
      carriedCustomName = undefined
      craftingInputs = Array.from({ length: 4 }, () => undefined)
    },
    onInventoryTransition: ({ slotIndex, slotBefore, carriedBefore, result }) => {
      const slotKey = String(slotIndex)
      const slotCustomName = context.customNames.get(slotKey)
      if (result._tag === 'PickedUp') {
        carriedCustomName = slotCustomName
        if (slotBefore === undefined || result.carried === undefined
          || result.carried.count >= slotBefore.count) {
          context.customNames.delete(slotKey)
        }
        return
      }
      if (result._tag === 'Placed' || result._tag === 'Merged') {
        if (carriedCustomName === undefined) context.customNames.delete(slotKey)
        else context.customNames.set(slotKey, carriedCustomName)
        if (result.carried === undefined) carriedCustomName = undefined
        return
      }
      if (result._tag === 'Swapped' && carriedBefore !== undefined) {
        if (carriedCustomName === undefined) context.customNames.delete(slotKey)
        else context.customNames.set(slotKey, carriedCustomName)
        carriedCustomName = slotCustomName
      }
    },
  })

  const snapshotWorkstationItems = (): SessionState['workstationItems'] => {
    const carried = inventoryInteraction.state().inventoryCarried
    const items = [...workstationInputs, ...craftingInputs, ...overflow, ...(carried !== undefined ? [{ stack: carried, name: carriedCustomName }] : [])]
      .filter((item): item is HeldItem => item !== undefined)
    return items.length === 0 ? undefined : items.map(({ stack, name }) => ({
      stack: { ...stack, durability: stack.durability ?? null }, name: name ?? null,
    }))
  }
  const returnHeld = (held: ReadonlyArray<HeldItem>): boolean => {
    if (held.length === 0) return true
    const returned = returnWorkstationItems(Effect.runSync(context.inventoryStorageSnapshot), context.customNames, held)
    const result = context.updatePlayerStorage(() => returned.storage)
    if (Result.isFailure(result)) return false
    context.customNames.clear()
    for (const [key, value] of returned.names) context.customNames.set(key, value)
    overflow = [...overflow, ...returned.overflow]
    context.markSessionDirty()
    return true
  }
  const restoreWorkstationItems = (items: SessionState['workstationItems']): boolean => returnHeld((items ?? []).map(({ stack, name }) => {
    const { durability, ...item } = stack
    return { stack: { ...item, ...(durability === null ? {} : { durability }) }, name: name ?? undefined }
  }))

  const projectedInventoryEnchantedItem = (slotIndex: number): EnchantedItem | null => {
    const storage = Effect.runSync(context.inventoryStorageSnapshot)
    return projectEnchantedItem(
      storage.inventory.slots[slotIndex],
      storage.inventoryDurability[slotIndex],
    )
  }
  const inventoryMeleeDamage = (slotIndex: number): number => {
    const storage = Effect.runSync(context.inventoryStorageSnapshot)
    const selectedItem = storage.inventory.slots[slotIndex]?.item ?? null
    // meleeDamageForItem rejects only values outside the item vocabulary; PlayerStorage comes
    // from mc-sim's InventoryService, whose restore paths decode every slot item.
    const baseDamage = Result.getOrThrow(meleeDamageForItem(selectedItem))
    const enchantedItem = projectEnchantedItem(
      storage.inventory.slots[slotIndex],
      storage.inventoryDurability[slotIndex],
    )
    return enchantedItem === null
      ? baseDamage
      : meleeDamageWithEnchantments(baseDamage, enchantedItem)
  }
  const playerIsDead = (): boolean => context.getPlayerHealthPoints() <= 0
  const coordinateKey = (x: number, y: number, z: number): string => `${x},${y},${z}`
  const itemNameOf = (item: ItemStack['item']): string =>
    Result.getOrThrow(getDisplayName({ id: item, kind: 'item', language: context.getLanguage() }))
  const interactionStatus = (): string => {
    const equipmentActionStatus = context.getEquipmentActionStatus()
    if (equipmentActionStatus !== '') return equipmentActionStatus
    const status = inventoryInteraction.state().status
    if (status === undefined) return ''
    switch (status._tag) {
      case 'Crafted':
        return `Crafted ${String(status.output.count)} ${itemNameOf(status.output.item)}`
      case 'MissingIngredients':
        return 'Missing ingredients'
      case 'NoRoom':
        return 'Inventory is full'
      case 'NoMatch':
        return 'No matching recipe'
    }
  }
  let touchControlsVisible = false
  let renderedCraftingSignature = ''
  const resetTouchInput = (reason: TouchLookResetReason): void => {
    context.resetPrimaryAttackGesture()
    context.touchLookState.set(resetTouchLook(context.touchLookState.get(), reason))
    context.clearHeldInput()
  }
  const syncTouchControls = (): void => {
    const presentation = touchControlsPresentation({
      touchAvailable: context.touchAvailable,
      playing: true,
      dead: context.getSyncedPlayerHealthPoints() <= 0,
      inventoryOpen: context.inventoryOpen.get() || context.tradeOpen.get() || context.brewingOpen.get(),
      overlayOpen: context.isOverlayOpen(),
      paused: context.getPaused(),
    })
    const wasVisible = touchControlsVisible
    touchControlsVisible = presentation.visible
    context.touchControlsParent.hidden = !presentation.visible
    context.touchControlsParent.inert = presentation.inert
    context.touchControlsParent.setAttribute('aria-hidden', String(!presentation.visible))
    if (wasVisible && !presentation.visible) resetTouchInput('state-transition')
  }
  const setFishingResult = (result: string): void => {
    context.setFishingResultState(result)
    context.documentBody.setAttribute('data-fishing-result', result)
    const fishingSession = context.getFishingSession()
    context.documentBody.setAttribute(
      'data-fishing-phase',
      fishingSession === undefined ? 'idle' : fishingPhase(fishingSession),
    )
  }
  const presentSwimmingState = (): void => {
    const swimmingState = context.getSwimmingState()
    const oxygen = Math.max(0, Math.ceil(swimmingState.oxygenSecs))
    context.swimmingHud.hidden = !swimmingState.fullySubmerged
    context.swimmingHud.textContent = `${String(oxygen)}/${String(MAX_SWIMMING_OXYGEN_SECS)}`
    context.documentBody.setAttribute('data-swimming', String(swimmingState.active))
    context.documentBody.setAttribute('data-swimming-pose', swimmingState.active ? 'swimming' : 'standing')
    context.documentBody.setAttribute('data-fully-submerged', String(swimmingState.fullySubmerged))
    context.documentBody.setAttribute('data-oxygen-seconds', String(swimmingState.oxygenSecs))
  }
  const renderPlayerUi = (): void => {
    const storage = Effect.runSync(context.inventoryStorageSnapshot)
    const durabilityBySlot = new Map<number, number>()
    storage.inventoryDurability.forEach((durability, slotIndex) => {
      if (durability !== null) {
        durabilityBySlot.set(slotIndex, durability.current / durability.max)
      }
    })
    const equipment = storage.equipment.slots
    const draft = inventoryInteraction.state()
    context.renderHud(storage, durabilityBySlot)
    const activeChestId = context.getActiveChestId()
    const container = activeChestId === undefined ? null : context.getActiveChestContainer(activeChestId)
    const containerScreen = containerScreenOf(container?.kind)
    context.mountScreen(context.getInventoryMode() === 'chest' && containerScreen.screen === 'machine'
      ? 'machine'
      : context.getInventoryMode())
    const selectedHotbarIndex = context.getSelectedHotbarIndex()
    const itemNames = itemDisplayNameOptionsFor(context.getLanguage())
    const selectedStack = storage.inventory.slots[selectedHotbarIndex]
    const selectedSlotKey = String(selectedHotbarIndex)
    const selectedSlot = selectedStack == null
      ? undefined
      : { itemId: selectedStack.item, count: selectedStack.count }
    const inventoryModel = inventoryScreenModel({
      inventory: storage.inventory,
      selectedHotbarIndex,
      durabilityBySlot,
      carried: draft.inventoryCarried ?? draft.carried,
      armour: [
        equipment.head ?? undefined,
        equipment.chest ?? undefined,
        equipment.legs ?? undefined,
        equipment.feet ?? undefined,
      ],
      offhand: equipment.offhand,
      crafting: {
        gridWidth: draft.grid.width,
        grid: draft.grid.cells,
        result: draft.preview,
      },
      mergeableSlotIndices: undefined,
    }, itemNames)
    const interaction = {
      focused: context.getInventoryFocus(),
      status: interactionStatus(),
    }
    if (context.getInventoryMode() === 'creative') {
      context.creativeView.render(inventoryModel.regions.flatMap((region) =>
        region.kind === 'slots' && region.id === 'hotbar' ? region.slots : []))
      return
    }
    if (!context.getMultiplayer() && context.getInventoryMode() === 'anvil') {
      const [left, right] = workstationInputs
      const plan = planWorkstationAnvil(left, right, context.getAnvilName())?.plan
      const levelCost = plan?.ok ? plan.levelCost : 0
      const spent = plan?.ok ? spendExperienceLevels(context.getTotalExperience(), levelCost) : undefined
      const slot = (item: HeldItem | undefined) => item === undefined ? undefined : { itemId: item.stack.item, count: item.stack.count }
      const output = left !== undefined && plan?.ok && spent !== undefined && Result.isSuccess(spent) && spent.success !== undefined
        ? anvilOutput(left, plan.output) : undefined
      const model = anvilViewModel({
        primaryInput: slot(left), secondaryInput: slot(right), output: slot(output),
        name: context.getAnvilName(), levelCost, rejectionReason: plan !== undefined && !plan.ok ? plan.reason : undefined,
      }, itemNames)
      context.anvilView.render({
        inventory: inventoryModel,
        playerLevel: screenIndex(context.getExperienceLevel()),
        invalidCombination: plan !== undefined && !plan.ok && plan.reason !== 'nothing-to-do',
        anvil: { ...model, slots: model.slots.map((view) => {
          const item = view.id === 'primary-input' ? left : view.id === 'secondary-input' ? right : output
          if (item === undefined) return view
          const withBook = withStoredEnchantments(view, item.stack)
          const enchantments = enchantmentsOf(item.stack)
          return enchantments.length === 0 ? withBook : { ...withBook, enchantments }
        }) },
      }, { focusedTarget: 'primary-input', status: context.getAnvilStatus() }, interaction)
      context.inventoryParent.querySelectorAll<HTMLElement>('[data-mx-ui="slot"][role="button"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
      return
    }
    if (!context.getMultiplayer() && context.getInventoryMode() === 'enchanting') {
      const bookshelfCount = context.getEnchantingTable()?.bookshelfCount
      displayedBookshelves = bookshelfCount
      const [input, material] = workstationInputs
      const lapis = material?.stack.count ?? 0
      const item = projectEnchantedItem(input?.stack, input?.stack.durability)
      const playerLevel = context.getExperienceLevel()
      const screenOffers: EnchantingScreenOffer[] = []
      const offerSnapshot = (offer: TableOffer | undefined, slot: 0 | 1 | 2) => {
        if (offer === undefined || bookshelfCount === undefined) return undefined
        const result = applyEnchantmentOffer({ seed: context.getEnchantmentSeed(), bookshelfCount, playerLevel, lapis, item }, offer.rolled)
        const rejectionReason = result.ok ? undefined : result.reason
        screenOffers[slot] = enchantingScreenOffer(offer, rejectionReason)
        return { enchantmentId: offer.enchantments[0].id, enchantmentLevel: offer.enchantments[0].level,
          levelCost: offer.requiredPlayerLevel, lapisCost: offer.lapisCost, rejectionReason }
      }
      const offers = bookshelfCount === undefined ? Result.succeed([undefined, undefined, undefined] as const)
        : enchantingTableOffers({ seed: context.getEnchantmentSeed(), item, bookshelfCount })
      const offerSnapshots: EnchantingTableSnapshot['offers'] = Result.isSuccess(offers)
        ? [offerSnapshot(offers.success[0], 0), offerSnapshot(offers.success[1], 1), offerSnapshot(offers.success[2], 2)]
        : [undefined, undefined, undefined]
      context.enchantingView.render({ inventory: inventoryModel, playerLevel: screenIndex(playerLevel), offers: screenOffers,
        enchanting: enchantingTableViewModel({
          item: input === undefined ? undefined : { itemId: input.stack.item, count: input.stack.count },
          lapis: material === undefined ? undefined : { itemId: material.stack.item, count: material.stack.count }, offers: offerSnapshots,
        }, itemNames),
      }, { focusedTarget: 'item', status: context.getEnchantingStatus() }, interaction)
      context.inventoryParent.querySelectorAll<HTMLElement>('[data-mx-ui="slot"][role="button"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
      return
    }
    if (context.getInventoryMode() === 'anvil') {
      const selectedDurability = storage.inventoryDurability[selectedHotbarIndex] ?? null
      const currentName = context.customNames.get(selectedSlotKey) ?? null
      const enchantedItem = enchantedItemOf(selectedStack, selectedDurability)
      const anvilName = context.getAnvilName()
      const needsRepair = selectedDurability !== null && selectedDurability.current < selectedDurability.max
      const iron = needsRepair
        ? storage.inventory.slots.find((candidate, index) =>
            index !== selectedHotbarIndex && candidate?.item === 'iron_ingot' && candidate.count > 0,
          )
        : undefined
      const planned = selectedStack == null
        ? undefined
        : planAnvilOperation({
            item: selectedStack.item,
            durability: selectedDurability,
            name: anvilName,
            currentName,
            ...(enchantedItem === undefined ? {} : { enchantedItem }),
            ...(iron === undefined ? {} : { material: { item: iron.item, count: iron.count } }),
          })
      const anvilPlan = planned === undefined || Result.isFailure(planned) ? undefined : planned.success
      const levelCost = anvilPlan?.ok === true ? anvilPlan.levelCost : 0
      const materialCost = anvilPlan?.ok === true ? anvilPlan.materialCost : 0
      const hasOperation = anvilPlan?.ok === true
      const spent = hasOperation
        ? spendExperienceLevels(context.getTotalExperience(), levelCost)
        : undefined
      const hasEnoughExperience = spent !== undefined && Result.isSuccess(spent) && spent.success !== undefined
      const needsIron = needsRepair && iron === undefined
      const invalidCombination = planned !== undefined && Result.isSuccess(planned) && !planned.success.ok
        && planned.success.reason !== 'nothing-to-do' && planned.success.reason !== 'too-expensive'
        && !(planned.success.reason === 'incompatible-input' && needsIron)
      const rejectionReason = planned === undefined
        ? 'Select an item in the hotbar'
        : Result.isFailure(planned)
          ? planned.failure.message
          : !planned.success.ok
            ? planned.success.reason === 'incompatible-input' && needsIron
              ? 'Requires one iron ingot'
              : planned.success.reason === 'nothing-to-do'
                ? 'Change the name or repair a damaged item'
                : planned.success.reason === 'too-expensive'
                  ? 'Anvil operation is too expensive'
                  : 'Anvil operation is invalid'
            : spent !== undefined && Result.isFailure(spent)
              ? spent.failure.message
              : !hasEnoughExperience
                ? `Requires level ${levelCost}`
                : undefined
      const anvilModel = anvilViewModel({
        primaryInput: selectedSlot,
        secondaryInput: anvilPlan?.ok === true && materialCost > 0 && iron !== undefined
          ? { itemId: iron.item, count: materialCost }
          : undefined,
        output: hasOperation && hasEnoughExperience
          ? selectedSlot
          : undefined,
        name: anvilName,
        levelCost,
        rejectionReason,
      }, itemNames)
      context.anvilView.render({
        inventory: inventoryModel,
        playerLevel: screenIndex(context.getExperienceLevel()),
        invalidCombination,
        anvil: { ...anvilModel, slots: anvilModel.slots.map((slot) => slot.empty ? slot : withStoredEnchantments(slot, slot.id === 'secondary-input' ? undefined : selectedStack)) },
      }, { focusedTarget: 'name', status: context.getAnvilStatus() })
      return
    }
    if (context.getInventoryMode() === 'enchanting') {
      const bookshelfCount = context.getEnchantingTable()?.bookshelfCount
      displayedBookshelves = bookshelfCount
      const lapis = storage.inventory.slots.reduce(
        (count, slot) => count + (slot?.item === 'lapis_lazuli' ? slot.count : 0),
        0,
      )
      const item = projectEnchantedItem(
        selectedStack,
        storage.inventoryDurability[selectedHotbarIndex],
      )
      const playerLevel = context.getExperienceLevel()
      const screenOffers: EnchantingScreenOffer[] = []
      const offerSnapshot = (offer: TableOffer | undefined, slot: 0 | 1 | 2) => {
        if (offer === undefined || bookshelfCount === undefined) return undefined
        const result = applyEnchantmentOffer({
          seed: context.getEnchantmentSeed(),
          bookshelfCount,
          playerLevel,
          lapis,
          item,
        }, offer.rolled)
        const rejectionReason = result.ok ? undefined : result.reason
        screenOffers[slot] = enchantingScreenOffer(offer, rejectionReason)
        return {
          enchantmentId: offer.enchantments[0].id,
          enchantmentLevel: offer.enchantments[0].level,
          levelCost: offer.requiredPlayerLevel,
          lapisCost: offer.lapisCost,
          rejectionReason,
        }
      }
      const offers = bookshelfCount === undefined ? Result.succeed([undefined, undefined, undefined] as const)
        : enchantingTableOffers({ seed: context.getEnchantmentSeed(), item, bookshelfCount })
      const offerSnapshots: EnchantingTableSnapshot['offers'] = Result.isSuccess(offers)
        ? [offerSnapshot(offers.success[0], 0), offerSnapshot(offers.success[1], 1), offerSnapshot(offers.success[2], 2)]
        : [undefined, undefined, undefined]
      const snapshot: EnchantingTableSnapshot = {
        item: selectedSlot,
        lapis: lapis > 0 ? { itemId: 'lapis_lazuli', count: lapis } : undefined,
        offers: offerSnapshots,
      }
      context.enchantingView.render({
        inventory: inventoryModel,
        playerLevel: screenIndex(playerLevel),
        offers: screenOffers,
        enchanting: enchantingTableViewModel(snapshot, itemNames),
      }, {
        focusedTarget: 'offer-1',
        status: Result.isFailure(offers)
          ? offers.failure._tag
          : context.getEnchantingStatus(),
      })
      return
    }
    if (context.getInventoryMode() === 'chest') {
      const slotSnapshot = (
        stack: ItemStack | null | undefined,
        durability: { readonly current: number; readonly max: number } | null | undefined,
      ) => stack == null
        ? undefined
        : {
            item: stack.item,
            count: stack.count,
            durability: durability == null ? undefined : durability.current / durability.max,
          }
      const chestSlots = container?.slots.map((slot) =>
        slotSnapshot(slot, slot?.durability)) ?? Array.from({ length: 27 }, () => undefined)
      const playerSlots = storage.inventory.slots.map((slot, index) =>
        slotSnapshot(slot, storage.inventoryDurability[index]))
      const chestSelected = context.getChestSelected()
      const selectedStack = chestSelected === undefined
        ? undefined
        : chestSelected.region === 'chest'
          ? chestSlots[chestSelected.slot]
          : playerSlots[chestSelected.slot]
      const snapshot = {
        chest: chestSlots,
        playerInventory: playerSlots,
        cursor: selectedStack === undefined
          ? undefined
          : { ...selectedStack, count: Math.min(selectedStack.count, chestSelectedCount) },
        selectedSlot: chestSelected,
      }
      const withBooks = (model: ChestStorageViewModel): ChestStorageViewModel =>
        withChestBooks(model, chestSelected, ({ region, slot }) =>
          region === 'chest' ? container?.slots[slot] : storage.inventory.slots[slot])
      const chestInteraction = { focusedSlot: context.getChestFocus(), status: context.getChestStatus() }
      if (containerScreen.screen === 'machine' && activeChestId !== undefined) {
        const machineModel = chestStorageMachineViewModel({
          ...snapshot,
          kind: containerScreen.kind,
          ...machineReadings(containerScreen.kind, activeChestId, context.containerMachineStatus),
        }, itemNames)
        context.machineView.render({ ...machineModel, storage: withBooks(machineModel.storage) }, chestInteraction)
        context.inventoryParent.querySelectorAll<HTMLElement>('[data-interaction-target="chest-storage-slot"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
        return
      }
      context.chestView.render({
        kind: containerScreen.screen === 'container' ? containerScreen.kind : 'chest',
        storage: withBooks(chestStorageViewModel({
          ...snapshot,
          chestSlotCount: chestStorageSlotCount(container?.slots.length),
        }, itemNames)),
      }, chestInteraction)
      context.inventoryParent.querySelectorAll<HTMLElement>('[data-interaction-target="chest-storage-slot"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
      return
    }
    if (context.getInventoryMode() === 'furnace') {
      const furnace = context.getActiveFurnaceState()
      // emptyFurnaceState() with no argument builds a constant default furnace.
      const state = furnace ?? Result.getOrThrow(emptyFurnaceState())
      const recipe = Result.getOrUndefined(matchSmeltingRecipe(state.input, state.station))
      const cookDurationSecs = recipe === undefined
        ? undefined
        : 'cookTimeSecs' in recipe
          ? recipe.cookTimeSecsByStation[state.station] ?? recipe.cookTimeSecs
          : recipe.cookDurationSecs
      const fuelRule = VANILLA_FUEL_RULES.find(
        (candidate) => candidate.fuel === state.fuel?.item,
      ) ?? VANILLA_FUEL_RULES[0]
      const canCook = state.fuelTimeRemainingSecs > 0
        || VANILLA_FUEL_RULES.some((candidate) => candidate.fuel === state.fuel?.item)
      const slot = (stack: Slot): FurnaceSnapshot['input'] =>
        stack === undefined ? undefined : { itemId: stack.item, count: stack.count }
      context.furnaceView.render({ inventory: inventoryModel, ...furnaceReadings(state, cookDurationSecs), furnace: furnaceViewModel({
        input: slot(state.input),
        fuel: slot(state.fuel),
        output: slot(state.output),
        cookProgress: canCook && cookDurationSecs !== undefined
          ? state.cookProgressSecs / cookDurationSecs
          : 0,
        burnProgress: state.fuelTimeRemainingSecs > 0 && fuelRule !== undefined
          ? state.fuelTimeRemainingSecs / fuelRule.burnTimeSecs
          : 0,
      }, itemNames) }, { focusedSlot: context.getFurnaceFocus(), status: context.getFurnaceStatus() },
      context.getMultiplayer() ? undefined : interaction)
      context.inventoryParent.querySelectorAll<HTMLElement>('[data-mx-ui="slot"][role="button"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
      context.inventoryParent.querySelectorAll<HTMLElement>('[data-interaction-target="furnace-slot"]').forEach((slot) => slot.setAttribute('draggable', 'true'))
      return
    }
    context.inventoryView.render({ inventory: inventoryModel, items: storage.inventory, recipes: context.recipeTable }, interaction)
    const craftingSignature = JSON.stringify([inventoryModel, interaction])
    // mx-ui rewrites every recipe card on each render, so an unchanged table is not rendered again.
    if (context.getInventoryMode() === 'craftingTable' && craftingSignature !== renderedCraftingSignature) {
      renderedCraftingSignature = craftingSignature
      const recipes = Result.getOrThrow(recipeBookOf(context.recipeTable, storage.inventory))
      context.craftingTableView.render({
        inventory: inventoryModel,
        recipes,
        recipeDetails: recipeShortages(recipes.uncraftable, storage.inventory),
      }, interaction)
    }
    context.inventoryParent.querySelectorAll<HTMLElement>('[data-mx-ui="slot"][role="button"]')
      .forEach((slot) => slot.setAttribute('draggable', 'true'))
  }
  const targetedCell = <E = never>(
    passesThrough: (cell: BlockPosition, block: number) => Effect.Effect<boolean, E> = () => Effect.succeed(false),
  ): Effect.Effect<TargetedCell | undefined, TargetedBlockFailure | E> => Effect.gen(function* () {
    const pose = yield* context.getPlayerPose()
    const blockReach = blockReachFor(context.isCreativeMode)
    const candidates: BlockPosition[] = []
    const visited = new Set<string>()
    yield* Effect.fromResult(targetBlockFromPlayerPose(pose, blockReach, (x, y, z) => {
      const key = `${String(x)},${String(y)},${String(z)}`
      if (!visited.has(key)) {
        visited.add(key)
        candidates.push(blockPosition(x, y, z))
      }
      return false
    }))
    const targetable = new Set<string>()
    for (const candidate of candidates) {
      const reading = yield* context.readBlockAt(candidate)
      if (reading._tag === 'Block' && reading.block !== 0 && !(yield* passesThrough(candidate, reading.block))) {
        targetable.add(coordinateKey(candidate.x, candidate.y, candidate.z))
        break
      }
    }
    const target = yield* Effect.fromResult(targetBlockFromPlayerPose(
      pose,
      blockReach,
      (x, y, z) => targetable.has(coordinateKey(x, y, z)),
    ))
    if (Option.isNone(target)) return undefined
    const cell = yield* Effect.fromResult(blockPositionOfPosition(target.value.position))
    const reading = yield* context.readBlockAt(cell)
    return reading._tag === 'Block'
      ? { target: { ...target.value, block: reading.block }, cell }
      : undefined
  })
  const targetedBlock = (): Effect.Effect<TargetedBlock | undefined, TargetedBlockFailure> =>
    Effect.map(targetedCell(), (found) => found?.target)
  // An empty bucket takes sources only, so its aim goes on through flowing and falling fluid.
  const isFluidFlow = (cell: BlockPosition, block: number): Effect.Effect<boolean, BlockStateCodecFailure> =>
    block === Option.getOrThrow(blockIdOf('water')) || block === Option.getOrThrow(blockIdOf('lava'))
      ? Effect.map(context.readBlockWithStateAt(cell), (reading) =>
          reading._tag === 'Block' && !isBucketCollectTarget(reading.block, reading.state))
      : Effect.succeed(false)
  const bucketTargetedBlock = (): Effect.Effect<TargetedBlock | undefined, BucketTargetFailure> =>
    Effect.map(targetedCell(isFluidFlow), (found) => found?.target)
  const nearestStronghold = (feet: Position) => Effect.fromResult(Result.gen(function* () {
    const seed = yield* NoiseSeed.result(context.getActiveSeed())
    const cell = yield* blockPositionOfPosition(feet)
    return nearestStrongholdSite(seed, cell.x, cell.z)
  }))
  const writeCells = (
    dimension: Dimension,
    edits: ReadonlyArray<WorldWriteBlockEdit>,
  ): Effect.Effect<void, WorldWriteFailure> => {
    const unique = uniqueEdits(edits)
    // An explosion can destroy no block, and the port rejects an empty batch.
    return unique.length === 0 ? Effect.void : context.writeBlocks(dimension, unique)
  }
  const materializeEndArrival = (): Effect.Effect<void, EndArrivalFailure> => Effect.gen(function* () {
    const arrival = endArrivalDescriptor(blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)))
    const dimensionContext = context.getOrCreateDimensionChunkContext('end')
    const exitPortalOpen = context.getExitPortalMaterialized()
    const edits = [
      ...arrival.platform.map(({ at, block }) => ({
        position: at,
        block: exitPortalOpen && isExitPortalCell(at) ? END_PORTAL_BLOCK.PORTAL : block,
      })),
      ...endPortalClearance().map((position) => ({ position, block: AIR_BLOCK })),
    ]
    const chunks = new Map<string, ChunkCoord>()
    for (const edit of edits) {
      const chunk = chunkCoordOfBlock(edit.position)
      chunks.set(chunkKeyOf(chunk), chunk)
    }
    for (const [key, chunk] of chunks) {
      if (!dimensionContext.streamLoaded.has(key)) {
        yield* dimensionContext.chunkStore.load(chunk)
        dimensionContext.streamLoaded.add(key)
      }
    }
    yield* writeCells('end', edits)
    const pose = yield* context.getPlayerPose()
    yield* context.restorePlayerForDimension(
      {
        ...pose,
        feetPosition: exitPortalOpen ? BESIDE_EXIT_PORTAL_POSITION : positionOfBlock(arrival.spawn),
        yawRadians: Math.PI,
      },
      'end',
    )
  })
  const returnToOverworld = (): Effect.Effect<void, OwnerBackedPlayerWriteError | BlockRegistryResolutionFailure> => Effect.gen(function* () {
    const pose = yield* context.getPlayerPose()
    const feetPosition = yield* Effect.fromResult(context.respawnFeetPosition())
    yield* context.restorePlayerForDimension({ ...pose, feetPosition }, 'overworld')
  })
  const settleEndTravel = (dimension: Dimension): void => {
    context.alignActiveDimension(dimension)
    context.resetSimState(true)
    context.markSessionDirty()
  }
  // Gameplay has already moved the player who stepped into a portal. The tick
  // that calls this aligns the dimension and recovers a failed travel.
  const applyEndPortalTravels = (): Effect.Effect<void, EndArrivalFailure> => Effect.gen(function* () {
    for (const travel of yield* context.drainEndPortalTravels()) {
      const entersEnd = travel.toDimension === 'end'
      yield* entersEnd ? materializeEndArrival() : returnToOverworld()
      context.queueEndAudio(entersEnd ? 'portalActivate' : 'exitPortal', positionOfBlock(travel.sourcePosition))
    }
  })
  const useEndFeature = (): Effect.Effect<boolean, EndFeatureFailure> => Effect.gen(function* () {
    if (context.getMultiplayer()) {
      const dimension = yield* context.getPlayerDimension()
      const inventory = yield* context.getInventorySnapshot()
      const selected = inventory.slots[context.getSelectedHotbarIndex()]
      if (dimension !== 'overworld' || selected?.item !== 'eye_of_ender') return false
      const found = yield* targetedCell()
      if (found?.target.block === END_PORTAL_BLOCK.FRAME_EMPTY) {
        const pose = yield* context.getPlayerPose()
        const site = yield* nearestStronghold(pose.feetPosition)
        if (Option.isSome(site)) {
          const center = endPortalCenterForStronghold(site.value)
          const offset = END_PORTAL_FRAME_OFFSETS.find((candidate) => isFrameCell(center, candidate, found.cell))
          if (offset !== undefined) {
            return context.sendEndProgressCommand({
              _tag: 'InsertEyeIntoEndPortalFrameCommand',
              frame: found.target.position,
            })
          }
        }
      }
      return context.sendEndProgressCommand({ _tag: 'ThrowEyeOfEnderCommand' })
    }
    const dimension = yield* context.getPlayerDimension()
    const pose = yield* context.getPlayerPose()
    if (dimension === 'end' && context.getExitPortalMaterialized()) {
      const target = yield* targetedBlock()
      if (target?.block === END_PORTAL_BLOCK.PORTAL) {
        const returned = yield* recoverTravel(
          returnToOverworld(),
          Effect.suspend(() => context.restorePlayerForDimension(pose, 'end')),
          () => context.notify('travelFailed'),
        )
        if (Option.isNone(returned)) return true
        settleEndTravel('overworld')
        context.queueEndAudio('exitPortal', pose.feetPosition)
        return true
      }
    }
    if (dimension === 'overworld' && context.getEndPortalComplete()) {
      const target = yield* targetedBlock()
      if (target?.block === END_PORTAL_BLOCK.PORTAL) {
        const arrived = yield* recoverTravel(
          materializeEndArrival(),
          context.restorePlayerForDimension(pose, 'overworld'),
          () => context.notify('travelFailed'),
        )
        if (Option.isNone(arrived)) return true
        settleEndTravel('end')
        context.queueEndAudio('portalActivate', target.position)
        return true
      }
    }
    const inventory = yield* context.getInventorySnapshot()
    const selectedHotbarIndex = context.getSelectedHotbarIndex()
    const selected = inventory.slots[selectedHotbarIndex]
    if (dimension !== 'overworld' || selected?.item !== 'eye_of_ender') return false
    const site = yield* nearestStronghold(pose.feetPosition)
    if (Option.isNone(site)) return false
    const center = endPortalCenterForStronghold(site.value)
    const isNearPortal = Math.hypot(
      center.x - pose.feetPosition.x,
      center.y - pose.feetPosition.y,
      center.z - pose.feetPosition.z,
    ) <= END_PORTAL_FRAME_SEARCH_DISTANCE
    const found = isNearPortal ? yield* targetedCell() : undefined
    if (isNearPortal) {
      for (const frameOffset of END_PORTAL_FRAME_OFFSETS) {
        const frameCell = yield* Effect.fromResult(blockCellOf({
          x: center.x + frameOffset.dx,
          y: center.y,
          z: center.z + frameOffset.dz,
        }))
        const reading = yield* context.readBlockAt(frameCell)
        if (reading._tag === 'Block'
          && (reading.block === END_PORTAL_BLOCK.FRAME_EMPTY || reading.block === END_PORTAL_BLOCK.FRAME_FILLED)) {
          context.endPortalFrames.set(context.endPortalFrameKey(frameCell), {
            position: frameCell,
            facing: frameOffset.facing,
            eye: reading.block === END_PORTAL_BLOCK.FRAME_FILLED,
          })
        }
      }
    }
    const offset = found === undefined
      ? undefined
      : END_PORTAL_FRAME_OFFSETS.find((candidate) => isFrameCell(center, candidate, found.cell))
    if (found?.target.block === END_PORTAL_BLOCK.FRAME_EMPTY && offset !== undefined) {
      const target = found.target
      yield* context.setBlockEffect(found.cell, END_PORTAL_BLOCK.FRAME_FILLED)
      context.endPortalFrames.set(context.endPortalFrameKey(target.position), {
        position: target.position,
        facing: offset.facing,
        eye: true,
      })
      if (!context.isCreativeMode) {
        yield* context.worldInventory.removeAt(selectedHotbarIndex, 'eye_of_ender', 1)
      }
      context.queueEndAudio('frameInsert', target.position)
      context.canvas.setAttribute('data-end-portal-progress', String(
        [...context.endPortalFrames.values()].filter((frame) => frame.eye).length,
      ))
      const completed = detectCompletedEndPortal((x, y, z) => {
        const frame = context.endPortalFrames.get(context.endPortalFrameKey({ x, y, z }))
        return frame === undefined
          ? undefined
          : {
              block: frame.eye ? END_PORTAL_BLOCK.FRAME_FILLED : END_PORTAL_BLOCK.FRAME_EMPTY,
              facing: frame.facing,
            }
      }, dimension, center)
      if (Option.isSome(completed)) {
        yield* writeCells(dimension, completed.value.materialization.map(({ at, block }) => ({ position: at, block })))
        context.setEndPortalComplete(true)
        context.queueEndAudio('portalActivate', positionOfBlock(center))
      }
      context.markSessionDirty()
      return true
    }
    const dx = site.value.x - pose.feetPosition.x
    const dz = site.value.z - pose.feetPosition.z
    context.canvas.setAttribute('data-stronghold-direction', String(Math.atan2(dx, -dz)))
    context.canvas.setAttribute('data-stronghold-distance', String(Math.round(Math.hypot(dx, dz))))
    if (!context.isCreativeMode) {
      yield* context.worldInventory.removeAt(selectedHotbarIndex, 'eye_of_ender', 1)
    }
    const breaks = context.getNextEyeOfEnderBreaks() ?? Math.random() < 0.2
    context.setNextEyeOfEnderBreaks(undefined)
    context.setEyeOfEnderRuntimeState(launchRuntimeEyeOfEnder(context.getEyeOfEnderRuntimeState(), {
      dimension,
      position: { ...pose.feetPosition, y: pose.feetPosition.y + EYE_LEVEL_OFFSET },
      target: { x: site.value.x, y: pose.feetPosition.y, z: site.value.z },
      breaks,
    }))
    context.queueEndAudio('eyeThrow', pose.feetPosition)
    context.markSessionDirty()
    return true
  })
  const fishingEnvironmentAt = (
    at: Position,
    isRaining: boolean,
  ): Effect.Effect<FishingEnvironment, FishingEnvironmentFailure> => Effect.gen(function* () {
    const isWater = (reading: BlockReading): Effect.Effect<boolean, BlockReadingFailure> =>
      reading._tag === 'Block'
        ? Effect.map(Effect.fromResult(blockTypeOfReading(reading.block)), (type) => type === 'water')
        : Effect.succeed(false)
    const origin = yield* Effect.fromResult(blockPositionOfPosition(at))
    const hasWater = yield* isWater(yield* context.readBlockAt(origin))
    if (!hasWater) return { hasWater: false, hasSkyAccess: false, isRaining, isOpenWater: false }

    let hasSkyAccess = true
    for (let y = origin.y + 1; y <= 127; y += 1) {
      const reading = yield* context.readBlockAt(yield* Effect.fromResult(blockCellOf({ x: origin.x, y, z: origin.z })))
      if (reading._tag === 'Block' && reading.block !== 0) {
        hasSkyAccess = false
        break
      }
    }

    let isOpenWater = true
    for (let x = origin.x - 2; x <= origin.x + 2 && isOpenWater; x += 1) {
      for (let z = origin.z - 2; z <= origin.z + 2; z += 1) {
        const water = yield* context.readBlockAt(yield* Effect.fromResult(blockCellOf({ x, y: origin.y, z })))
        const above = yield* context.readBlockAt(yield* Effect.fromResult(blockCellOf({ x, y: origin.y + 1, z })))
        if (!(yield* isWater(water)) || above._tag !== 'Block' || above.block !== 0) {
          isOpenWater = false
          break
        }
      }
    }
    return { hasWater, hasSkyAccess, isRaining, isOpenWater }
  })
  const furnaceTargetOf = (source: EventTarget | null): FurnaceSlotId | undefined => {
    if (!(source instanceof Element)) return undefined
    const interactive = source.closest<HTMLElement>(
      '[data-interaction-target="furnace-slot"]',
    )
    if (interactive === null || !context.inventoryParent.contains(interactive)) return undefined
    const slot = interactive.dataset['interactionSlot']
    return slot === 'input' || slot === 'fuel' || slot === 'output' ? slot : undefined
  }
  const chestTargetOf = (source: EventTarget | null): ChestStorageSlotTarget | undefined => {
    if (!(source instanceof Element)) return undefined
    const interactive = source.closest<HTMLElement>(
      '[data-interaction-target="chest-storage-slot"]',
    )
    if (interactive === null || !context.inventoryParent.contains(interactive)) return undefined
    const region = interactive.dataset['interactionRegion']
    const slot = Number(interactive.dataset['interactionSlot'])
    if ((region !== 'chest' && region !== 'player') || !Number.isInteger(slot)) return undefined
    const activeChestId = context.getActiveChestId()
    const container = activeChestId === undefined ? null : context.getActiveChestContainer(activeChestId)
    const intent = chestStorageSlotClickIntent(
      { region, slot },
      chestStorageSlotCount(container?.slots.length),
    )
    return intent?._tag === 'SlotClicked' ? intent.target : undefined
  }
  const playerStorage = (): PlayerStorage => Effect.runSync(context.inventoryStorageSnapshot)
  const storedContentAt = (location: StorageLocation): SlotContent =>
    contentAt(playerStorage(), context.customNames, location)
  const inventoryContentAt = (slotIndex: number): SlotContent => storedContentAt({ _tag: 'Inventory', slotIndex })
  const setCustomName = (key: string, name: string | undefined): void => {
    if (name === undefined) context.customNames.delete(key)
    else context.customNames.set(key, name)
  }
  /** Replaces the given slots in one write. False leaves every slot unchanged. */
  const writeContents = (changes: ReadonlyArray<readonly [StorageLocation, SlotContent]>): boolean => {
    const written = context.updatePlayerStorage((storage) =>
      changes.reduce((next, [location, content]) => withContentAt(next, location, content), storage))
    if (Result.isFailure(written)) return false
    for (const [location, content] of changes) setCustomName(metadataKeyOf(location), content?.name)
    return true
  }
  const sameChestTarget = (
    left: ChestStorageSlotTarget,
    right: ChestStorageSlotTarget,
  ): boolean => left.region === right.region && left.slot === right.slot
  const updateActiveFurnace = (state: FurnaceState): void => {
    if (context.updateActiveFurnaceState(state)) context.markSessionDirty()
  }
  const awardFurnaceOutput = (item: ItemStack['item'], count: number): void => {
    Result.getOrThrow(context.restoreVitalsAtExperience(context.getTotalExperience() + furnaceExperience(item, count, Math.random())))
  }
  const chestMetadataKey = (containerId: string, { region, slot }: ChestStorageSlotTarget): string =>
    region === 'chest' ? context.containerMetadataKey(containerId, slot) : String(slot)
  const chestContentAt = (containerId: string, target: ChestStorageSlotTarget): SlotContent => {
    if (target.region === 'player') return inventoryContentAt(target.slot)
    const stored = context.getActiveChestContainer(containerId)?.slots[target.slot]
    if (stored == null) return undefined
    const { durability, ...stack } = stored
    return {
      stack: { ...stack, ...(durability == null ? {} : { durability }) },
      name: context.customNames.get(chestMetadataKey(containerId, target)),
    }
  }
  const slotCommands = createSlotCommandSteps()
  const inventoryStep = (
    commandOf: () => Parameters<PlayerUiRuntimeContext['sendInventoryCommand']>[0] | undefined,
  ): SlotCommandStep => ({
    channel: 'inventory',
    send: () => {
      const command = commandOf()
      if (command === undefined) return 'stop'
      return context.sendInventoryCommand(command) ? 'sent' : 'busy'
    },
  })
  const containerStep = (
    containerId: string,
    source: ChestStorageSlotTarget,
    target: ChestStorageSlotTarget,
    count: number,
  ): SlotCommandStep => {
    const item = chestContentAt(containerId, source)?.stack.item
    return {
      channel: 'facility',
      send: () => {
        if (chestContentAt(containerId, source)?.stack.item !== item) return 'stop'
        const action = source.region === 'player'
          ? {
              _tag: 'move-item' as const,
              source: { _tag: 'player-slot' as const, slot: source.slot },
              destination: { _tag: 'container-slot' as const, slot: target.slot },
              count,
            }
          : {
              _tag: 'move-item' as const,
              source: { _tag: 'container-slot' as const, slot: source.slot },
              destination: { _tag: 'player-slot' as const, slot: target.slot },
              count,
            }
        return context.sendFacilityCommand({ _tag: 'ContainerCommand', containerId, action }) ? 'sent' : 'busy'
      },
    }
  }
  const startChestSteps = (steps: ReadonlyArray<SlotCommandStep>): boolean => {
    const sent = slotCommands.start(steps)
    context.setChestStatus(sent ? 'Move pending server approval' : 'Another facility action is pending')
    return sent
  }
  /** Commands reach a filled slot only through an empty one, so an exchange needs one in the inventory. */
  const emptyInventorySlot = (): number | undefined =>
    [...HOTBAR_INDICES, ...MAIN_INDICES].find((slot) => inventoryContentAt(slot) === undefined)
  const whileSlotHolds = <Command>(slot: number, { stack: { item } }: HeldItem, command: Command) => (): Command | undefined =>
    inventoryContentAt(slot)?.stack.item === item ? command : undefined
  /** Moves `count` items to a slot of the other inventory. False leaves both slots unchanged. */
  const transferChestStack = (
    containerId: string,
    source: ChestStorageSlotTarget,
    target: ChestStorageSlotTarget,
    count: number,
  ): boolean => {
    if (context.getMultiplayer()) return startChestSteps([containerStep(containerId, source, target, count)])
    const result = context.transferContainerItem({
      direction: source.region === 'chest' ? 'ContainerToPlayer' : 'PlayerToContainer',
      containerId,
      playerSlot: source.region === 'player' ? source.slot : target.slot,
      containerSlot: source.region === 'chest' ? source.slot : target.slot,
      count,
    })
    if (result._tag === 'Transferred') {
      const sourceMetadataKey = chestMetadataKey(containerId, source)
      context.copyItemMetadata(sourceMetadataKey, chestMetadataKey(containerId, target))
      if (chestContentAt(containerId, source) === undefined) context.deleteItemMetadata(sourceMetadataKey)
      context.setChestStatus(`Moved ${String(result.count)} ${itemNameOf(result.item)}`)
      context.markSessionDirty()
      return true
    }
    if (result._tag === 'ContainerNotFound') {
      context.setActiveChestId(undefined)
      context.setChestSelected(undefined)
      setInventoryOpen(false)
      return false
    }
    context.setChestStatus(result._tag === 'DestinationFull'
      ? 'Destination slot is full'
      : result._tag === 'DestinationMismatch'
        ? 'Destination contains another item'
        : 'Transfer unavailable')
    return false
  }
  const activateChestSlot = (target: ChestStorageSlotTarget, button: 'left' | 'right' = 'left'): void => {
    const activeChestId = context.getActiveChestId()
    if (playerIsDead() || context.getBowInteractionLocked() || activeChestId === undefined) return
    context.setChestFocus(target)
    const selected = context.getChestSelected()
    if (selected === undefined) {
      const content = chestContentAt(activeChestId, target)
      if (content === undefined) {
        context.setChestStatus('Slot is empty')
      } else {
        chestSelectedCount = button === 'left' ? Number.POSITIVE_INFINITY : Math.ceil(content.stack.count / 2)
        context.setChestSelected(target)
        context.setChestStatus(`Selected ${itemNameOf(content.stack.item)}`)
      }
      renderPlayerUi()
      return
    }
    if (sameChestTarget(selected, target)) {
      context.setChestSelected(undefined)
      context.setChestStatus('Selection cleared')
      renderPlayerUi()
      return
    }
    if (selected.region === target.region) {
      context.setChestStatus('Choose a slot in the other inventory')
      renderPlayerUi()
      return
    }
    const source = chestContentAt(activeChestId, selected)
    if (source === undefined) {
      context.setChestSelected(undefined)
      context.setChestStatus('Source slot is empty')
      renderPlayerUi()
      return
    }
    const destination = chestContentAt(activeChestId, target)
    if (
      destination?.stack.item === source.stack.item
      && !(context.sameItemMetadata(chestMetadataKey(activeChestId, selected), chestMetadataKey(activeChestId, target))
        && sameEnchantments(source.stack, destination.stack))
    ) {
      context.setChestStatus('Destination contains different item metadata')
      renderPlayerUi()
      return
    }
    const held = Math.min(source.stack.count, chestSelectedCount)
    const count = button === 'left' ? held : 1
    if (transferChestStack(activeChestId, selected, target, count)) {
      chestSelectedCount = held - count
      if (chestSelectedCount === 0) context.setChestSelected(undefined)
    }
    renderPlayerUi()
  }
  const quickMoveChestSlot = (target: ChestStorageSlotTarget): void => {
    const activeChestId = context.getActiveChestId()
    if (playerIsDead() || context.getBowInteractionLocked() || activeChestId === undefined) return
    context.setChestFocus(target)
    context.setChestSelected(undefined)
    const moving = chestContentAt(activeChestId, target)
    if (moving === undefined) {
      context.setChestStatus('Slot is empty')
      renderPlayerUi()
      return
    }
    const slots = target.region === 'player'
      ? (context.getActiveChestContainer(activeChestId)?.slots ?? []).map((_, slot) => ({ region: 'chest' as const, slot }))
      : [...HOTBAR_INDICES.toReversed(), ...MAIN_INDICES.toReversed()].map((slot) => ({ region: 'player' as const, slot }))
    const steps = quickMoveSteps(moving, slots.map((slot) => ({
      target: slot,
      content: chestContentAt(activeChestId, slot),
    })))
    if (steps.length === 0) context.setChestStatus('No room for the stack')
    else if (context.getMultiplayer()) {
      startChestSteps(steps.map((step) => containerStep(activeChestId, target, step.target, step.count)))
    } else {
      let moved = 0
      for (const step of steps) {
        if (!transferChestStack(activeChestId, target, step.target, step.count)) break
        moved += step.count
      }
      if (moved > 0) context.setChestStatus(`Moved ${String(moved)} ${itemNameOf(moving.stack.item)}`)
    }
    renderPlayerUi()
  }
  const swapChestWithHotbar = (
    target: ChestStorageSlotTarget,
    hotbarIndex: number,
  ): Effect.Effect<void> => Effect.gen(function* () {
    const activeChestId = context.getActiveChestId()
    if (activeChestId === undefined || context.getChestSelected() !== undefined) return
    if (target.region === 'player') {
      swapLocationWithHotbar({ _tag: 'Inventory', slotIndex: target.slot }, hotbarIndex)
      return
    }
    const hotbarTarget = { region: 'player' as const, slot: hotbarIndex }
    const stored = chestContentAt(activeChestId, target)
    const hotbar = chestContentAt(activeChestId, hotbarTarget)
    if (stored === undefined) {
      if (hotbar === undefined) return
      transferChestStack(activeChestId, hotbarTarget, target, hotbar.stack.count)
    } else if (hotbar === undefined) {
      transferChestStack(activeChestId, target, hotbarTarget, stored.stack.count)
    } else if (context.getMultiplayer()) {
      const free = emptyInventorySlot()
      if (hotbar.name !== undefined || enchantmentsOf(hotbar.stack).length > 0) {
        context.setChestStatus('The server keeps named and enchanted items out of chests')
      } else if (free === undefined) context.setChestStatus('Inventory is full')
      else startChestSteps([
        containerStep(activeChestId, target, { region: 'player', slot: free }, stored.stack.count),
        containerStep(activeChestId, hotbarTarget, target, hotbar.stack.count),
        inventoryStep(whileSlotHolds(free, stored, { _tag: 'swap-items', source: free, destination: hotbarIndex })),
      ])
    } else {
      yield* exchangeChestWithHotbar(activeChestId, target.slot, stored, hotbarIndex, hotbar)
    }
    renderPlayerUi()
  })
  const exchangeChestWithHotbar = (
    containerId: string,
    chestSlot: number,
    stored: HeldItem,
    hotbarIndex: number,
    hotbar: HeldItem,
  ): Effect.Effect<void> => Effect.gen(function* () {
    const before = yield* context.worldInventory.containerStorageSnapshot
    const { durability, ...stack } = hotbar.stack
    const nested = hotbar.stack.item === 'shulker_box'
      && before.containers.some(({ id, kind }) => id === containerId && kind === 'shulker_box')
    const replaced = nested ? undefined : yield* Effect.result(context.worldInventory.restoreContainerStorage({
      ...before,
      containers: before.containers.map((container) => container.id !== containerId ? container : {
        ...container,
        slots: container.slots.map((slot, index) =>
          index === chestSlot ? { ...stack, durability: durability ?? null } : slot),
      }),
    }))
    if (replaced === undefined || Result.isFailure(replaced)) {
      context.setChestStatus('Transfer unavailable')
      return
    }
    if (!writeContents([[{ _tag: 'Inventory', slotIndex: hotbarIndex }, stored]])) {
      yield* Effect.orDie(context.worldInventory.restoreContainerStorage(before))
      context.setChestStatus('Transfer unavailable')
      return
    }
    setCustomName(context.containerMetadataKey(containerId, chestSlot), hotbar.name)
    context.setChestStatus(`Moved ${String(stored.stack.count)} ${itemNameOf(stored.stack.item)}`)
    context.markSessionDirty()
  })
  const activateFurnaceSlot = (slot: FurnaceSlotId): void => {
    const activeFurnaceKey = context.getActiveFurnaceKey()
    if (playerIsDead() || context.getBowInteractionLocked() || activeFurnaceKey === undefined) return
    context.setFurnaceFocus(slot)
    context.setFurnaceStatus('')
    const furnace = context.getActiveFurnaceState()
    if (furnace === undefined) return
    if (context.getMultiplayer()) {
      const selected = Effect.runSync(context.inventoryService.snapshot).slots[context.getSelectedHotbarIndex()]
      const stack = slot === 'output' ? furnace.output : selected
      if (stack === null || stack === undefined) {
        context.setFurnaceStatus('Slot is empty')
        renderPlayerUi()
        return
      }
      const selectedHotbarIndex = context.getSelectedHotbarIndex()
      const sent = context.sendFacilityCommand(slot === 'output'
        ? {
            _tag: 'FurnaceCommand',
            furnaceId: activeFurnaceKey,
            action: {
              _tag: 'take-output',
              source: { _tag: 'furnace-slot', slot: 'output' },
              destination: { _tag: 'player-slot', slot: selectedHotbarIndex },
              count: stack.count,
            },
          }
        : {
            _tag: 'FurnaceCommand',
            furnaceId: activeFurnaceKey,
            action: {
              _tag: 'move-item',
              source: { _tag: 'player-slot', slot: selectedHotbarIndex },
              destination: { _tag: 'furnace-slot', slot },
              count: 1,
            },
          })
      context.setFurnaceStatus(sent ? 'Transfer pending server approval' : 'Another facility action is pending')
      renderPlayerUi()
      return
    }
    if (slot === 'output') {
      const output = furnace.output
      if (output !== undefined) {
        const added = Effect.runSync(Effect.result(context.addInventoryItem(output.item, output.count)))
        if (Result.isFailure(added)) {
          context.setFurnaceStatus(added.failure._tag)
          renderPlayerUi()
          return
        }
        const accepted = output.count - added.success
        const remainder: Result.Result<Slot, ItemStackFailure> = accepted === output.count
          ? Result.succeed(undefined)
          : itemStack(output.item, output.count - accepted)
        if (Result.isFailure(remainder)) {
          context.setFurnaceStatus(remainder.failure._tag)
        } else if (accepted > 0) {
          updateActiveFurnace({ ...furnace, output: remainder.success })
          awardFurnaceOutput(output.item, accepted)
        } else {
          context.setFurnaceStatus('Inventory is full')
        }
      }
      renderPlayerUi()
      return
    }

    const selected = Effect.runSync(context.inventoryService.snapshot).slots[context.getSelectedHotbarIndex()]
    const current = furnace[slot]
    const accepted = slot === 'input'
      ? Result.getOrUndefined(matchSmeltingRecipe(selected, furnace.station)) !== undefined
      : VANILLA_FUEL_RULES.some((rule) => rule.fuel === selected?.item)
    if (selected === undefined || !accepted) {
      context.setFurnaceStatus(slot === 'input' ? 'Item cannot be smelted' : 'Item is not a fuel')
      renderPlayerUi()
      return
    }
    if (current !== undefined && (current.item !== selected.item
      || !sameEnchantments(current, selected)
      || current.count >= maxStackCountForItem(current.item))) {
      context.setFurnaceStatus('Furnace slot is full')
      renderPlayerUi()
      return
    }
    const nextSlot = itemStack(selected.item, (current?.count ?? 0) + 1, {
      components: (current ?? selected).components,
    })
    if (Result.isFailure(nextSlot)) {
      context.setFurnaceStatus(nextSlot.failure._tag)
      renderPlayerUi()
      return
    }
    const removal = Effect.runSync(Effect.result(
      context.removeInventoryAt(context.getSelectedHotbarIndex(), selected.item, 1),
    ))
    if (Result.isFailure(removal)) {
      context.setFurnaceStatus(removal.failure._tag)
      renderPlayerUi()
      return
    }
    if (removal.success._tag === 'Removed' && removal.success.removed > 0) {
      updateActiveFurnace({
        ...furnace,
        [slot]: nextSlot.success,
      })
    }
    renderPlayerUi()
  }
  const targetOf = (source: EventTarget | null): InventoryInteractionTarget | undefined => {
    if (!(source instanceof Element)) return undefined
    const interactive = source.closest<HTMLElement>('[role="button"]')
    if (interactive === null || !context.inventoryParent.contains(interactive)) return undefined
    if (interactive.matches('[data-mx-ui="crafting-output"]')) {
      return { kind: 'crafting-output' }
    }
    if (!interactive.matches('[data-mx-ui="slot"]')) return undefined
    const region = interactive.closest<HTMLElement>('[data-region]')?.dataset['region']
    const index = Number(interactive.dataset['slotIndex'])
    if (
      !Number.isInteger(index) ||
      (region !== 'hotbar' && region !== 'main' && region !== 'crafting-grid'
        && region !== 'armour' && region !== 'offhand')
    ) {
      return undefined
    }
    return { kind: 'slot', region, index }
  }
  const focusRenderedTarget = (): void => {
    const inventoryMode = context.getInventoryMode()
    if (inventoryMode === 'anvil' || inventoryMode === 'enchanting' || inventoryMode === 'creative') return
    const activeScreen = inventoryMode === 'furnace'
      ? 'furnace'
      : inventoryMode === 'chest'
        ? 'chest-storage'
        : 'inventory'
    context.inventoryParent.querySelector<HTMLElement>(
      `[data-mx-ui="${activeScreen}"] [role="button"][tabindex="0"]`,
    )?.focus()
  }
  const settleAfterPlayerDamage = (): void => {
    if (playerIsDead()) {
      context.setSwimmingState(initialPlayerSwimmingRuntimeState())
      presentSwimmingState()
      context.resetPrimaryAttackGesture()
      context.resetSimState(false)
    }
    syncTouchControls()
  }
  const presentStageAppliedPlayerDamage = (
    damage: PlayerDamage,
    minimumHealthPoints: EntityHealthPoints,
  ): void => {
    if (context.getMultiplayer()) {
      if (damage.amount > 0) context.queuePlayerDamage(damage.amount, minimumHealthPoints)
      return
    }
    // A death is handled by the frame-level health check around the stage run.
    if (damage.amount > 0) context.audio.play(PLAYER_HURT_CUE)
    settleAfterPlayerDamage()
  }
  const applyPlayerDamage = (
    damage: PlayerDamage,
    minimumHealthPoints: EntityHealthPoints = NO_MINIMUM_HEALTH,
    mitigation: PlayerDamageMitigation = 'unmitigated',
  ): number | void => {
    if (context.isCreativeMode) return
    if (mitigation === 'applied') {
      presentStageAppliedPlayerDamage(damage, minimumHealthPoints)
      return
    }
    const equipment = Effect.runSync(context.worldInventory.equipmentSnapshot)
    const enchantedArmor = (['head', 'chest', 'legs', 'feet'] as const).flatMap((slot) => {
      const equippedItem = equipment.slots[slot]
      if (equippedItem === null) return []
      const projected = projectEnchantedItem(equippedItem, equippedItem.durability)
      return projected === null ? [] : [projected]
    })
    const armoredDamage = mitigation === 'mitigated'
      ? damage
      : armorDamageWithEnchantments(
          damage,
          armorPointsForEquipment(equipment),
          enchantedArmor,
          armorToughnessForEquipment(equipment),
        )
    let reducedDamage = armoredDamage
    let absorptionDamage = 0
    if (isHostDealtDamage(damage.cause)) {
      const statusEffects = context.getStatusEffects()
      const multiplayer = context.getMultiplayer()
      const effectiveState = multiplayer
        ? Schema.decodeUnknownSync(ValidatedStatusEffectStateSchema)({ ...statusEffects, absorptionHealthPoints: 0 })
        : statusEffects
      const absorbed = damageAfterStatusEffects(effectiveState, armoredDamage)
      if (!multiplayer) {
        absorptionDamage = (statusEffects.absorptionHealthPoints ?? 0) - (absorbed.state.absorptionHealthPoints ?? 0)
        if (absorbed.state !== statusEffects) context.setStatusEffects(absorbed.state)
      }
      reducedDamage = { ...armoredDamage, amount: absorbed.damage }
    }
    if (context.getMultiplayer()) {
      if (reducedDamage.amount > 0) {
        context.queuePlayerDamage(reducedDamage.amount, minimumHealthPoints)
      }
      return
    }
    if (reducedDamage.amount <= 0) {
      settleAfterPlayerDamage()
      return absorptionDamage
    }
    const healthBefore = context.getPlayerHealthPoints()
    context.applyVitalsDamage(reducedDamage)
    const damagedVitals = context.getVitalsDamageSnapshot()
    if (damagedVitals.healthPoints < minimumHealthPoints) {
      context.restoreVitalsDamage({ ...damagedVitals, healthPoints: minimumHealthPoints })
    }
    const healthAfter = context.getPlayerHealthPoints()
    if (healthAfter < healthBefore) {
      const wear = mitigation === 'mitigated' ? 0 : armorDurabilityWearFromPreMitigationDamage(damage)
      if (wear > 0) {
        for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
          const wornItem = equipment.slots[slot]?.item
          if (wornItem !== undefined && wornItem !== UNWORN_BY_HITS) {
            const enchantedItem = enchantedArmor.find(
              (item) => item.item === wornItem,
            )
            const appliedWear = enchantedItem === undefined
              ? wear
              : durabilityWearWithEnchantments(
                  wear,
                  enchantedItem,
                  Array.from({ length: wear }, () => Math.random()),
                )
            if (appliedWear === 0) continue
            const result = Effect.runSync(
              context.worldInventory.damageAt({ _tag: 'Equipment', slot }, appliedWear),
            )
            if (result._tag === 'Broken') context.customNames.delete(context.equipmentMetadataKey(slot))
          }
        }
      }
      context.audio.play(PLAYER_HURT_CUE)
    }
    if (healthBefore > 0 && playerIsDead() && !context.getMultiplayer()) {
      context.handleLocalPlayerDeath()
    }
    settleAfterPlayerDamage()
    return absorptionDamage + Math.max(0, healthBefore - healthAfter)
  }
  const explosionBlockAt = (cell: ExplosionBlockPosition, destroysResistantBlocks: boolean) =>
    Result.gen(function* () {
      const reading = Effect.runSync(context.readBlockAt(yield* blockCellOf(cell)))
      if (reading._tag !== 'Block') return undefined
      const block = yield* BlockId.result(reading.block)
      return yield* explosionBlockOf(block, { blueSkull: destroysResistantBlocks })
    })
  const applyWorldExplosion = (
    center: Readonly<{ x: number; y: number; z: number }>,
    radius: number,
    seed: number,
    destroysResistantBlocks: boolean,
    blockCenter?: Readonly<{ x: number; y: number; z: number }>,
  ): Result.Result<void, WorldExplosionFailure> => {
    // planExplosion's block reader is synchronous and has no failure channel, so the first
    // read failure is kept here and returned instead of applying a plan over unreadable cells.
    const readFailures: Array<WorldExplosionFailure> = []
    const planned = Result.gen(function* () {
      const impactCenter = position(
        yield* PositionAxis.result(center.x),
        yield* PositionAxis.result(center.y),
        yield* PositionAxis.result(center.z),
      )
      const request = {
        radius,
        seed,
        blocks: (cell: ExplosionBlockPosition) => {
          if (readFailures.length > 0) return undefined
          const block = explosionBlockAt(cell, destroysResistantBlocks)
          if (Result.isSuccess(block)) return block.success
          readFailures.push(block.failure)
          return undefined
        },
      }
      const impact = yield* planExplosion({ ...request, center: impactCenter, entities: context.getEntitiesForExplosion() })
      const terrain = blockCenter === undefined ? impact : yield* planExplosion({
        ...request,
        center: position(
          yield* PositionAxis.result(blockCenter.x),
          yield* PositionAxis.result(blockCenter.y),
          yield* PositionAxis.result(blockCenter.z),
        ),
        entities: [],
      })
      const readFailure = readFailures[0]
      if (readFailure !== undefined) return yield* Result.fail(readFailure)
      return { effects: impact.entityEffects, destroyed: yield* Result.all(terrain.destroyedBlocks.map(blockCellOf)) }
    })
    const explosion = Effect.gen(function* () {
      const { effects, destroyed } = yield* Effect.fromResult(planned)
      const dimension = yield* context.getPlayerDimension()
      yield* writeCells(dimension, destroyed.map((cell) => ({ position: cell, block: AIR_BLOCK })))
      const settled = context.getMultiplayer()
        ? Result.succeed(undefined)
        : yield* Effect.result(context.settleNetherPortals(dimension, destroyed))
      context.resolveExplosionEffects(effects)
      const playerPosition = (yield* context.getPlayerPose()).feetPosition
      const playerDistance = Math.hypot(
        playerPosition.x - center.x,
        playerPosition.y + 0.9 - center.y,
        playerPosition.z - center.z,
      )
      if (playerDistance < radius) {
        const exposure = 1 - playerDistance / radius
        applyPlayerDamage({
          amount: ((exposure * exposure + exposure) / 2) * 7 * radius + 1,
          cause: 'generic',
        })
      }
      context.markSessionDirty()
      yield* Effect.fromResult(settled)
    })
    return Effect.runSync(Effect.result(explosion))
  }

  const inventorySlotOf = (target: InventoryActionTarget): number | undefined => {
    if (target.kind !== 'slot') return undefined
    if (target.region === 'hotbar') return target.index
    if (target.region === 'main') return 9 + target.index
    return undefined
  }
  // Pointer and close interactions never set data-equipment-action, so their failures
  // show only the status text. The next successful interaction clears that text unless
  // a dispatched action has replaced it since.
  let interactionRejection: string | undefined
  const rejectInventoryAction = (_action: InventoryAction, reason: string): void => {
    interactionRejection = undefined
    context.setEquipmentActionStatus(reason)
    context.documentBody.setAttribute('data-equipment-action', `rejected:${reason}`)
    renderPlayerUi()
  }
  const settledInventoryInteraction = (result: Result.Result<unknown, InventoryInteractionError>): boolean => {
    if (Result.isFailure(result)) {
      interactionRejection = result.failure._tag
      context.setEquipmentActionStatus(result.failure._tag)
      return false
    }
    if (interactionRejection !== undefined && context.getEquipmentActionStatus() === interactionRejection) {
      context.setEquipmentActionStatus('')
    }
    interactionRejection = undefined
    return true
  }
  const completeInventoryAction = (): void => {
    context.setEquipmentActionStatus('')
    context.documentBody.setAttribute('data-equipment-action', 'accepted')
    context.markSessionDirty()
    renderPlayerUi()
  }
  const unequip = (
    action: InventoryAction,
    slot: EquipmentSlotId,
    inventorySlot?: number,
  ): void => {
    if (context.getMultiplayer()) {
      const command = inventorySlot === undefined
        ? { _tag: 'unequip-item' as const, equipmentSlot: slot }
        : { _tag: 'unequip-item' as const, equipmentSlot: slot, destination: inventorySlot }
      if (!context.sendInventoryCommand(command)) {
        rejectInventoryAction(action, 'Inventory update is pending')
        return
      }
      context.setEquipmentActionStatus('')
      context.documentBody.setAttribute('data-equipment-action', 'pending')
      renderPlayerUi()
      return
    }
    const result = Effect.runSync(context.worldInventory.unequipToInventory(slot, inventorySlot))
    if (result._tag === 'Unequipped') {
      context.moveItemMetadata(context.equipmentMetadataKey(slot), String(result.slotIndex))
      completeInventoryAction()
    }
    else rejectInventoryAction(action, result._tag === 'Empty'
      ? 'Equipment slot is empty'
      : result._tag === 'OccupiedInventorySlot'
        ? 'Inventory slot is occupied'
        : result._tag === 'InventoryFull'
          ? 'Inventory is full'
          : 'Invalid equipment action')
  }
  const equip = (
    action: InventoryAction,
    inventorySlot: number,
    equipmentSlot: EquipmentSlotId,
  ): void => {
    if (context.getMultiplayer()) {
      if (!context.sendInventoryCommand({ _tag: 'equip-item', source: inventorySlot, equipmentSlot })) {
        rejectInventoryAction(action, 'Inventory update is pending')
        return
      }
      context.setEquipmentActionStatus('')
      context.documentBody.setAttribute('data-equipment-action', 'pending')
      renderPlayerUi()
      return
    }
    const result = Effect.runSync(context.worldInventory.equipFromInventory(inventorySlot, equipmentSlot))
    if (result._tag === 'Equipped') {
      context.copyItemMetadata(String(inventorySlot), context.equipmentMetadataKey(equipmentSlot))
      if (inventoryContentAt(inventorySlot) === undefined) context.deleteItemMetadata(String(inventorySlot))
      completeInventoryAction()
    }
    else rejectInventoryAction(action, result._tag === 'Empty'
      ? 'Inventory slot is empty'
      : result._tag === 'Occupied'
        ? 'Equipment slot is occupied'
        : result._tag === 'Incompatible'
          ? `Item cannot be equipped in ${equipmentSlot}`
          : 'Invalid equipment action')
  }
  const sendInventoryMove = (
    action: InventoryAction,
    command: Parameters<PlayerUiRuntimeContext['sendInventoryCommand']>[0],
  ): boolean => startInventorySteps(action, [inventoryStep(() => command)])
  const startInventorySteps = (action: InventoryAction, steps: ReadonlyArray<SlotCommandStep>): boolean => {
    if (!slotCommands.start(steps)) {
      rejectInventoryAction(action, 'Inventory update is pending')
      return false
    }
    context.setEquipmentActionStatus('')
    context.documentBody.setAttribute('data-equipment-action', 'pending')
    renderPlayerUi()
    return true
  }
  const moveInventoryItem = (
    action: InventoryAction,
    source: number,
    destination: number,
    requestedCount?: number,
  ): boolean => {
    if (source === destination) {
      rejectInventoryAction(action, 'Source and destination are the same slot')
      return false
    }
    const inventory = Effect.runSync(context.getInventorySnapshot())
    const sourceStack = inventory.slots[source]
    const destinationStack = inventory.slots[destination]
    if (sourceStack === undefined) {
      rejectInventoryAction(action, 'Source slot is empty')
      return false
    }
    if (context.getMultiplayer()) {
      if (requestedCount !== undefined && destinationStack !== undefined && destinationStack.item !== sourceStack.item) {
        rejectInventoryAction(action, 'Destination contains another item')
        return false
      }
      const count = Math.min(
        requestedCount ?? sourceStack.count,
        sourceStack.count,
        destinationStack === undefined
          ? sourceStack.count
          : maxStackCountForItem(sourceStack.item) - destinationStack.count,
      )
      const command = requestedCount === undefined && destinationStack !== undefined && destinationStack.item !== sourceStack.item
        ? { _tag: 'swap-items' as const, source, destination }
        : {
          _tag: 'move-item' as const,
          source,
          destination,
          count,
        }
      if ('count' in command && command.count <= 0) {
        rejectInventoryAction(action, 'Destination stack is full')
        return false
      }
      return sendInventoryMove(action, command)
    }
    if (inventoryInteraction.state().inventoryCarried !== undefined) {
      rejectInventoryAction(action, 'Place the carried stack first')
      return false
    }
    const pickedUp = Effect.runSync(Effect.result(inventoryInteraction.clickInventoryItem(source, 'left')))
    if (Result.isFailure(pickedUp)) {
      rejectInventoryAction(action, pickedUp.failure._tag)
      return false
    }
    const placed = Effect.runSync(Effect.result(inventoryInteraction.clickInventoryItem(destination, 'left')))
    if (Result.isFailure(placed)) {
      rejectInventoryAction(action, placed.failure._tag)
      return false
    }
    completeInventoryAction()
    return true
  }
  const clickEquipmentSlot = (slot: EquipmentSlotId, button: 'left' | 'right'): void => {
    const action: InventoryAction = { kind: 'click', target: { kind: 'equipment-slot', slot } }
    const selection = context.getMultiplayer() ? context.getMultiplayerInventorySelection() : null
    if (selection !== null) {
      context.setMultiplayerInventorySelection(null)
      equip(action, selection.source, slot)
      return
    }
    const carried = inventoryInteraction.state().inventoryCarried
    if (context.getMultiplayer() || (carried === undefined && button === 'left')) {
      unequip(action, slot)
      return
    }
    const location = { _tag: 'Equipment', slot } as const
    const worn = storedContentAt(location)
    const next = clickSlot(
      location,
      worn,
      carried === undefined ? undefined : { stack: carried, name: carriedCustomName },
      button,
    )
    if (next === undefined) {
      rejectInventoryAction(action, carried === undefined
        ? 'Equipment slot is empty'
        : `Item cannot be equipped in ${slot}`)
      return
    }
    if (!writeContents([[location, next.slot]])) {
      rejectInventoryAction(action, 'Invalid equipment action')
      return
    }
    carriedCustomName = next.hand?.name
    inventoryInteraction.holdInventoryStack(next.hand?.stack)
    completeInventoryAction()
  }
  const quickMoveInventorySlot = (action: InventoryAction, inventorySlot: number, moving: HeldItem): void => {
    const slots = inventorySlot < HOTBAR_SIZE ? MAIN_INDICES : HOTBAR_INDICES
    const steps = quickMoveSteps(moving, slots.map((target) => ({ target, content: inventoryContentAt(target) })))
    if (steps.length === 0) {
      rejectInventoryAction(action, 'No room for the stack')
      return
    }
    if (context.getMultiplayer()) {
      startInventorySteps(action, steps.map(({ target, count }) => inventoryStep(whileSlotHolds(
        inventorySlot,
        moving,
        { _tag: 'move-item', source: inventorySlot, destination: target, count },
      ))))
      return
    }
    const moved = steps.reduce((total, { count }) => total + count, 0)
    if (writeContents([
      [{ _tag: 'Inventory', slotIndex: inventorySlot }, withCount(moving, moving.stack.count - moved)],
      ...steps.map(({ target, result }) => [{ _tag: 'Inventory' as const, slotIndex: target }, result] as const),
    ])) completeInventoryAction()
    else rejectInventoryAction(action, 'Inventory update failed')
  }
  const shiftClickInventorySlot = (action: InventoryAction, inventorySlot: number): void => {
    const moving = inventoryContentAt(inventorySlot)
    if (moving === undefined) {
      rejectInventoryAction(action, 'Slot is empty')
      return
    }
    const { item } = moving.stack
    const equipmentSlot = equipmentDefinitionFor(item)?.slot
    if (
      equipmentSlot !== undefined && (equipmentSlot !== 'offhand' || item === 'shield')
      && storedContentAt({ _tag: 'Equipment', slot: equipmentSlot }) === undefined
    ) equip(action, inventorySlot, equipmentSlot)
    else quickMoveInventorySlot(action, inventorySlot, moving)
  }
  const swapWornWithHotbar = (
    action: InventoryAction,
    location: Extract<StorageLocation, { readonly _tag: 'Equipment' }>,
    worn: HeldItem,
    hotbarIndex: number,
    hotbar: HeldItem,
  ): void => {
    const free = emptyInventorySlot()
    if (swapWithHotbar(location, worn, hotbar) === undefined) {
      rejectInventoryAction(action, `Item cannot be equipped in ${location.slot}`)
    } else if (free === undefined) rejectInventoryAction(action, 'Inventory is full')
    else startInventorySteps(action, [
      inventoryStep(() => ({ _tag: 'unequip-item', equipmentSlot: location.slot, destination: free })),
      inventoryStep(whileSlotHolds(hotbarIndex, hotbar, { _tag: 'equip-item', source: hotbarIndex, equipmentSlot: location.slot })),
      inventoryStep(whileSlotHolds(free, worn, { _tag: 'swap-items', source: free, destination: hotbarIndex })),
    ])
  }
  const swapLocationWithHotbar = (location: StorageLocation, hotbarIndex: number): void => {
    if (location._tag === 'Inventory' && location.slotIndex === hotbarIndex) return
    const action: InventoryAction = {
      kind: 'click',
      target: { kind: 'slot', region: 'hotbar', index: hotbarIndex },
    }
    const slot = storedContentAt(location)
    const hotbar = inventoryContentAt(hotbarIndex)
    if (slot === undefined && hotbar === undefined) return
    if (context.getMultiplayer()) {
      if (location._tag === 'Inventory') {
        if (slot === undefined) moveInventoryItem(action, hotbarIndex, location.slotIndex)
        else if (hotbar === undefined) moveInventoryItem(action, location.slotIndex, hotbarIndex)
        else sendInventoryMove(action, { _tag: 'swap-items', source: location.slotIndex, destination: hotbarIndex })
      } else if (hotbar === undefined) unequip(action, location.slot, hotbarIndex)
      else if (slot === undefined) equip(action, hotbarIndex, location.slot)
      else swapWornWithHotbar(action, location, slot, hotbarIndex, hotbar)
      return
    }
    const next = swapWithHotbar(location, slot, hotbar)
    if (next !== undefined && writeContents([
      [location, next.slot],
      [{ _tag: 'Inventory', slotIndex: hotbarIndex }, next.hotbar],
    ])) completeInventoryAction()
    else rejectInventoryAction(action, location._tag === 'Equipment'
      ? `Item cannot be equipped in ${location.slot}`
      : 'Inventory update failed')
  }
  const locationOf = (target: InventoryActionTarget): StorageLocation | undefined => {
    if (target.kind === 'equipment-slot') return { _tag: 'Equipment', slot: target.slot }
    const slotIndex = inventorySlotOf(target)
    return slotIndex === undefined ? undefined : { _tag: 'Inventory', slotIndex }
  }
  const slotKeysBlocked = (): boolean =>
    !context.inventoryOpen.get() || playerIsDead() || context.getBowInteractionLocked()
    || inventoryInteraction.state().inventoryCarried !== undefined
    || context.getMultiplayerInventorySelection() !== null
  const swapHoveredWithHotbar = (hotbarIndex: number): Effect.Effect<void> => Effect.gen(function* () {
    if (slotKeysBlocked()) return
    if (!context.getMultiplayer() && hoveredFurnaceSlot !== undefined) {
      const slot = hoveredFurnaceSlot
      const furnace = context.getActiveFurnaceState()
      const hotbar = inventoryContentAt(hotbarIndex)
      if (furnace === undefined || (slot === 'output' && hotbar !== undefined)
        || (slot === 'fuel' && hotbar !== undefined && hotbar.stack.item !== 'bucket' && !VANILLA_FUEL_RULES.some((rule) => rule.fuel === hotbar.stack.item))
        || hotbar?.name !== undefined || hotbar?.stack.durability !== undefined) return
      const current = furnace[slot]
      if (!context.updateActiveFurnaceState({ ...furnace, [slot]: hotbar?.stack })) return
      if (!writeContents([[{ _tag: 'Inventory', slotIndex: hotbarIndex }, current === undefined ? undefined : { stack: current, name: undefined }]])) {
        context.updateActiveFurnaceState(furnace)
        return
      }
      if (slot === 'output' && current !== undefined) awardFurnaceOutput(current.item, current.count)
      completeInventoryAction()
      return
    }
    const mode = stationMode()
    if (mode !== undefined && hoveredWorkstationSlot !== undefined) {
      const index = hoveredWorkstationSlot
      const hotbar = inventoryContentAt(hotbarIndex)
      const current = workstationInputs[index]
      const placed = hotbar === undefined ? undefined : clickWorkstationSlot(mode, index, undefined, hotbar, 'left')
      if (hotbar !== undefined && placed === undefined) return
      if (current !== undefined && placed?.hand !== undefined) return
      if (!writeContents([[{ _tag: 'Inventory', slotIndex: hotbarIndex }, current ?? placed?.hand]])) return
      setWorkstationInput(index, placed?.slot)
      completeInventoryAction()
      return
    }
    if (hoveredChestTarget !== undefined) {
      yield* swapChestWithHotbar(hoveredChestTarget, hotbarIndex)
      return
    }
    const location = hoveredTarget === undefined ? undefined : locationOf(hoveredTarget)
    if (location !== undefined) swapLocationWithHotbar(location, hotbarIndex)
  })
  const dropHoveredThroughServer = (request: 'one' | 'stack'): void => {
    const countOf = ({ stack }: HeldItem): number => request === 'stack' ? stack.count : 1
    const dropFrom = (source: number, content: HeldItem): SlotCommandStep => inventoryStep(whileSlotHolds(
      source,
      content,
      { _tag: 'drop-item', source, destination: 'world', count: countOf(content) },
    ))
    if (hoveredChestTarget !== undefined) {
      const containerId = context.getActiveChestId()
      if (containerId === undefined || context.getChestSelected() !== undefined) return
      const content = chestContentAt(containerId, hoveredChestTarget)
      if (content === undefined) return
      const free = emptyInventorySlot()
      if (hoveredChestTarget.region === 'player') startChestSteps([dropFrom(hoveredChestTarget.slot, content)])
      else if (free === undefined) context.setChestStatus('Inventory is full')
      else startChestSteps([
        containerStep(containerId, hoveredChestTarget, { region: 'player', slot: free }, countOf(content)),
        dropFrom(free, content),
      ])
      renderPlayerUi()
      return
    }
    const location = hoveredTarget === undefined ? undefined : locationOf(hoveredTarget)
    const content = location === undefined ? undefined : storedContentAt(location)
    if (hoveredTarget === undefined || location === undefined || content === undefined) return
    const action: InventoryAction = { kind: 'click', target: hoveredTarget }
    if (location._tag === 'Inventory') {
      startInventorySteps(action, [dropFrom(location.slotIndex, content)])
      return
    }
    const free = emptyInventorySlot()
    if (free === undefined) rejectInventoryAction(action, 'Inventory is full')
    else startInventorySteps(action, [
      inventoryStep(() => ({ _tag: 'unequip-item', equipmentSlot: location.slot, destination: free })),
      dropFrom(free, content),
    ])
  }
  const takeHoveredItem = (
    request: 'one' | 'stack',
  ): Effect.Effect<HeldItem | undefined> => Effect.gen(function* () {
    if (slotKeysBlocked()) return undefined
    if (!context.getMultiplayer() && hoveredFurnaceSlot !== undefined) {
      const furnace = context.getActiveFurnaceState()
      const slot = hoveredFurnaceSlot
      const stack = furnace?.[slot]
      if (furnace === undefined || stack === undefined) return undefined
      const count = request === 'stack' ? stack.count : 1
      const item = { stack, name: undefined }
      if (!context.updateActiveFurnaceState({ ...furnace, [slot]: withCount(item, stack.count - count)?.stack })) return undefined
      if (slot === 'output') awardFurnaceOutput(stack.item, count)
      completeInventoryAction()
      return withCount(item, count)
    }
    if (context.getMultiplayer()) {
      dropHoveredThroughServer(request)
      return undefined
    }
    if (stationMode() !== undefined && hoveredWorkstationSlot !== undefined) {
      const index = hoveredWorkstationSlot
      const content = workstationInputs[index]
      if (content === undefined) return undefined
      const count = request === 'stack' ? content.stack.count : 1
      setWorkstationInput(index, withCount(content, content.stack.count - count), count === content.stack.count)
      context.markSessionDirty()
      renderPlayerUi()
      return withCount(content, count)
    }
    const taken = (content: HeldItem): HeldItem | undefined =>
      withCount(content, request === 'stack' ? content.stack.count : 1)
    if (hoveredChestTarget?.region === 'chest') {
      const containerId = context.getActiveChestId()
      const target = hoveredChestTarget
      if (containerId === undefined || context.getChestSelected() !== undefined) return undefined
      const content = chestContentAt(containerId, target)
      const thrown = content === undefined ? undefined : taken(content)
      if (thrown === undefined) return undefined
      const extracted = yield* context.worldInventory.extractContainerItem({
        containerId,
        containerSlot: target.slot,
        count: thrown.stack.count,
      })
      if (extracted._tag !== 'Extracted') return undefined
      if (chestContentAt(containerId, target) === undefined) {
        setCustomName(context.containerMetadataKey(containerId, target.slot), undefined)
      }
      return thrown
    }
    if (hoveredChestTarget !== undefined && context.getChestSelected() !== undefined) return undefined
    const location: StorageLocation | undefined = hoveredChestTarget !== undefined
      ? { _tag: 'Inventory', slotIndex: hoveredChestTarget.slot }
      : hoveredTarget === undefined ? undefined : locationOf(hoveredTarget)
    if (location === undefined) return undefined
    const content = storedContentAt(location)
    const thrown = content === undefined ? undefined : taken(content)
    if (content === undefined || thrown === undefined) return undefined
    return writeContents([[location, withCount(content, content.stack.count - thrown.stack.count)]])
      ? thrown
      : undefined
  })
  const takeOverflow = (): ReadonlyArray<HeldItem> => {
    const taken = overflow
    overflow = []
    return taken
  }
  const previewCrafting = (): void => { Effect.runSync(inventoryInteraction.preview()) }
  const placeRecipe = (operation: RecipePlacementOperation): void => {
    const mode = context.getInventoryMode()
    const state = inventoryInteraction.state()
    if ((mode !== 'player' && mode !== 'craftingTable') || operation.gridWidth !== state.grid.width
      || state.grid.height !== operation.gridWidth || state.inventoryCarried !== undefined || state.carried !== undefined
      || context.hasPendingCrafting() || context.getMultiplayerInventorySelection() !== null) return
    const recipe = context.recipeTable.find((entry) => entry.id === operation.recipeId)
    if (recipe === undefined) return
    const multiplayer = context.getMultiplayer()
    const plan = planRecipePlacement(recipe, operation.gridWidth, playerStorage(), context.customNames, multiplayer ? [] : craftingInputs)
    if (plan === undefined) return
    if (!multiplayer) {
      if (Result.isFailure(context.updatePlayerStorage(() => plan.storage))) return
      context.customNames.clear()
      for (const [key, value] of plan.names) context.customNames.set(key, value)
      craftingInputs = [...plan.inputs]
      context.markSessionDirty()
    }
    inventoryInteraction.setCraftingState(craftingGrid(state.grid, plan.inputs))
    previewCrafting()
    renderPlayerUi()
  }
  const clickCraftingInput = (index: number, button: 'left' | 'right'): void => {
    if (index < 0 || index >= craftingInputs.length) return
    const carried = inventoryInteraction.state().inventoryCarried
    const hand = carried === undefined ? undefined : { stack: carried, name: carriedCustomName }
    const next = clickSlot({ _tag: 'Inventory', slotIndex: index }, craftingInputs[index], hand, button)
    if (next === undefined) return
    craftingInputs[index] = next.slot
    carriedCustomName = next.hand?.name
    inventoryInteraction.holdInventoryStack(next.hand?.stack)
    inventoryInteraction.setCraftingState(craftingGrid(inventoryInteraction.state().grid, craftingInputs))
    previewCrafting()
    context.markSessionDirty()
  }
  const dispatchInventoryAction = (action: InventoryAction): void => {
    if (action.kind === 'drag') {
      if (action.source.kind === 'slot' && action.target.kind === 'equipment-slot') {
        const sourceSlot = inventorySlotOf(action.source)
        if (sourceSlot !== undefined) equip(action, sourceSlot, action.target.slot)
        else rejectInventoryAction(action, 'Crafting slots cannot equip items')
        return
      }
      if (action.source.kind === 'equipment-slot' && action.target.kind === 'slot') {
        const targetSlot = inventorySlotOf(action.target)
        if (targetSlot !== undefined) unequip(action, action.source.slot, targetSlot)
        else rejectInventoryAction(action, 'Equipment cannot move to crafting slots')
        return
      }
      if (action.source.kind === 'slot' && action.target.kind === 'slot') {
        const sourceSlot = inventorySlotOf(action.source)
        const targetSlot = inventorySlotOf(action.target)
        if (!context.getMultiplayer() && (action.source.region === 'crafting-grid' || action.target.region === 'crafting-grid')) {
          if (inventoryInteraction.state().inventoryCarried !== undefined || context.hasPendingCrafting()) return
          const source = action.source.region === 'crafting-grid'
            ? craftingInputs[action.source.index]
            : sourceSlot === undefined ? undefined : inventoryContentAt(sourceSlot)
          if (source === undefined) return
          activateInventoryTarget(action.source)
          activateInventoryTarget(action.target)
          if (inventoryInteraction.state().inventoryCarried !== undefined) activateInventoryTarget(action.source)
          completeInventoryAction()
          return
        }
        if (sourceSlot !== undefined && action.target.region === 'crafting-grid') {
          rejectInventoryAction(action, 'Crafting drag is unavailable in multiplayer')
          return
        }
        if (sourceSlot === undefined || targetSlot === undefined) {
          rejectInventoryAction(action, 'Crafting slots cannot move inventory items')
        } else {
          moveInventoryItem(action, sourceSlot, targetSlot)
        }
        return
      }
      rejectInventoryAction(action, 'Drag between these slots is not supported')
      return
    }
    if (action.target.kind === 'equipment-slot') {
      if (action.kind === 'shift-click') unequip(action, action.target.slot)
      else clickEquipmentSlot(action.target.slot, 'left')
      return
    }
    if (action.kind === 'shift-click') {
      const inventorySlot = inventorySlotOf(action.target)
      if (inventorySlot === undefined) rejectInventoryAction(action, 'Item cannot be equipped')
      else shiftClickInventorySlot(action, inventorySlot)
      return
    }
    context.setEquipmentActionStatus('')
    activateInventoryTarget(action.target)
  }
  const activateInventoryTarget = (
    target: InventoryInteractionTarget,
    button: 'left' | 'right' = 'left',
  ): void => {
    if (playerIsDead() || context.getBowInteractionLocked()) return
    context.setInventoryFocus(target)
    const inventorySlot = target.kind !== 'slot'
      ? undefined
      : target.region === 'hotbar'
        ? target.index
        : target.region === 'main'
          ? 9 + target.index
          : undefined
    const actionTarget = inventoryActionTarget(target)
    if (context.getMultiplayer() && inventorySlot !== undefined && actionTarget !== null) {
      const selection = context.getMultiplayerInventorySelection()
      const sourceStack = Effect.runSync(context.getInventorySnapshot()).slots[inventorySlot]
      if (selection === null) {
        if (sourceStack === undefined) {
          context.setEquipmentActionStatus('Source slot is empty')
          context.documentBody.setAttribute('data-equipment-action', 'rejected:source-empty')
        } else {
          context.setMultiplayerInventorySelection({
            source: inventorySlot,
            remaining: button === 'right' ? Math.ceil(sourceStack.count / 2) : sourceStack.count,
            mode: button === 'right' ? 'split' : 'all',
          })
          context.setEquipmentActionStatus(button === 'right'
            ? 'Select destinations to place one item each'
            : 'Select an inventory destination')
          context.documentBody.setAttribute('data-equipment-action', 'selecting')
        }
      } else if (selection.source === inventorySlot) {
        context.setMultiplayerInventorySelection(null)
        context.setEquipmentActionStatus('')
        context.documentBody.setAttribute('data-equipment-action', 'accepted')
      } else {
        const moved = selection.mode === 'split'
          ? button === 'right' ? 1 : selection.remaining
          : undefined
        if (moveInventoryItem({ kind: 'click', target: actionTarget }, selection.source, inventorySlot, moved)) {
          const remaining = moved === undefined ? 0 : selection.remaining - moved
          context.setMultiplayerInventorySelection(remaining > 0 ? { ...selection, remaining } : null)
        }
      }
      renderPlayerUi()
      return
    }
    if (target.kind === 'crafting-output') {
      if (!context.getMultiplayer()) {
        const state = inventoryInteraction.state()
        const match = state.preview ?? { _tag: 'NoMatch' as const }
        const next = craftInputs(playerStorage(), context.customNames, craftingInputs, match)
        if ('storage' in next) {
          const storage = next.storage
          if (Result.isFailure(context.updatePlayerStorage(() => storage))) return
          context.customNames.clear()
          for (const [key, value] of next.names) context.customNames.set(key, value)
          craftingInputs = next.inputs
          inventoryInteraction.setCraftingState(craftingGrid(state.grid, craftingInputs))
          previewCrafting()
          context.markSessionDirty()
        }
        inventoryInteraction.setCraftingState(inventoryInteraction.state().grid, next.result)
      } else context.requestCrafting()
    } else if (target.region === 'crafting-grid') {
      if (context.hasPendingCrafting()) return
      if (!context.getMultiplayer()) {
        clickCraftingInput(target.index, button)
        renderPlayerUi()
        return
      }
      const selected = context.getMultiplayerInventorySelection()
      const occupied = inventoryInteraction.state().grid.cells[target.index]
      const selectedItem = selected === null ? undefined : inventoryContentAt(selected.source)?.stack
      if (button === 'right' && selected !== null && occupied !== undefined && occupied.item === selectedItem?.item) return
      if (
        context.getMultiplayer()
        && context.getMultiplayerInventorySelection() !== null
        && inventoryInteraction.state().carried === undefined
      ) {
        const selection = context.getMultiplayerInventorySelection()
        if (selection === null) return
        const pickedUp = Effect.runSync(Effect.result(inventoryInteraction.pickupInventoryItem(selection.source)))
        const placed = Result.isFailure(pickedUp)
          ? pickedUp
          : Effect.runSync(Effect.result(inventoryInteraction.interactCraftingCellFromInventory(target.index)))
        if (settledInventoryInteraction(placed)) {
          const remaining = selection.remaining - 1
          context.setMultiplayerInventorySelection(remaining > 0 ? { ...selection, remaining } : null)
          context.setEquipmentActionStatus('')
          context.documentBody.setAttribute('data-equipment-action', 'accepted')
        }
      } else {
        settledInventoryInteraction(
          Effect.runSync(Effect.result(inventoryInteraction.interactCraftingCellFromInventory(target.index))),
        )
      }
      previewCrafting()
    } else if (target.region === 'hotbar') {
      settledInventoryInteraction(Effect.runSync(Effect.result(inventoryInteraction.clickInventoryItem(target.index, button))))
    } else if (target.region === 'main') {
      settledInventoryInteraction(Effect.runSync(Effect.result(inventoryInteraction.clickInventoryItem(9 + target.index, button))))
    }
    if (inventorySlot !== undefined && !context.getMultiplayer()) previewCrafting()
    renderPlayerUi()
  }
  const activateAnvilOutput = (shift = false): void => {
    if (context.getMultiplayer()) {
      context.setAnvilStatus(context.requestAnvil()
        ? 'Applying anvil operation...'
        : 'Anvil operation is unavailable')
      renderPlayerUi()
      return
    }
    const left = workstationInputs[0]
    const right = workstationInputs[1]
    const plan = planWorkstationAnvil(left, right, context.getAnvilName())?.plan
    if (left === undefined || plan === undefined || !plan.ok || inventoryInteraction.state().inventoryCarried !== undefined) return
    const output = anvilOutput(left, plan.output)
    const experience = context.getTotalExperience()
    const spent = spendExperienceLevels(experience, plan.levelCost)
    if (output === undefined || Result.isFailure(spent) || spent.success === undefined) return
    const steps = shift ? quickMoveSteps(output, [...MAIN_INDICES, ...HOTBAR_INDICES].map((slotIndex) => ({ target: slotIndex, content: inventoryContentAt(slotIndex) }))) : []
    if (shift && steps.reduce((sum, step) => sum + step.count, 0) !== output.stack.count) return
    const restored = context.restoreVitalsAtExperience(spent.success)
    if (Result.isFailure(restored)) {
      context.setAnvilStatus(restored.failure._tag)
      renderPlayerUi()
      return
    }
    if (shift && !writeContents(steps.map(({ target, result }) => [{ _tag: 'Inventory', slotIndex: target }, result] as const))) {
      context.restoreVitalsAtExperience(experience)
      return
    }
    setWorkstationInput(0, withCount(left, left.stack.count - output.stack.count))
    workstationInputs[1] = right === undefined ? undefined : withCount(right, right.stack.count - plan.materialCost)
    if (!shift) {
      carriedCustomName = output.name
      inventoryInteraction.holdInventoryStack(output.stack)
    }
    const status = right?.stack.item === 'enchanted_book' ? 'Item enchanted'
      : output.name === undefined ? 'Item repaired' : `Renamed to ${output.name}`
    context.setAnvilStatus(status)
    context.documentBody.setAttribute('data-anvil-result', status)
    completeInventoryAction()
  }
  const activateEnchantingOffer = (slot: 0 | 1 | 2): void => {
    const bookshelfCount = context.getEnchantingTable()?.bookshelfCount
    if (bookshelfCount === undefined || bookshelfCount !== displayedBookshelves) {
      context.setEnchantingStatus('Enchanting table is unavailable or changed')
      renderPlayerUi()
      return
    }
    if (context.getMultiplayer()) {
      context.setEnchantingStatus(context.requestEnchanting(slot)
        ? 'Applying enchantment...'
        : 'Enchanting is unavailable')
      renderPlayerUi()
      return
    }
    const selected = workstationInputs[0]
    const material = workstationInputs[1]
    if (selected === undefined) return
    const lapis = material?.stack.count ?? 0
    const playerLevel = context.getExperienceLevel()
    const seed = context.getEnchantmentSeed()
    const item = projectEnchantedItem(selected.stack, selected.stack.durability)
    const offers = enchantingTableOffers({ seed, item, bookshelfCount })
    if (Result.isFailure(offers)) {
      context.setEnchantingStatus(offers.failure._tag)
      renderPlayerUi()
      return
    }
    const offer = offers.success[slot]
    if (offer === undefined) return
    const result = applyEnchantmentOffer({
      seed,
      bookshelfCount,
      playerLevel,
      lapis,
      item,
    }, offer.rolled)
    if (!result.ok || result.state.item === null) {
      context.setEnchantingStatus(result.ok ? 'No item selected' : result.reason)
      renderPlayerUi()
      return
    }
    const nextLevel = ExperienceLevel.result(result.state.playerLevel)
    if (Result.isFailure(nextLevel)) {
      context.setEnchantingStatus(nextLevel.failure._tag)
      renderPlayerUi()
      return
    }
    const { enchantments } = result.state.item
    let enchantedStack = withEnchantments(selected.stack, enchantments)
    if (selected.stack.item === 'book') {
      const book = itemStack('enchanted_book', 1)
      const stored = storedEnchantmentsComponent(Object.fromEntries(enchantments.map(({ id, level }) => [`minecraft:${id}`, level])))
      if (Result.isFailure(book) || Result.isFailure(stored)) return
      enchantedStack = { ...book.success, components: { ...book.success.components, storedEnchantments: stored.success } }
    }
    const experienceRestored = context.restoreVitalsAtExperience(totalExperienceAtLevel(nextLevel.success))
    if (Result.isFailure(experienceRestored)) {
      context.setEnchantingStatus(experienceRestored.failure._tag)
      renderPlayerUi()
      return
    }
    workstationInputs[0] = { ...selected, stack: enchantedStack }
    workstationInputs[1] = material === undefined ? undefined : withCount(material, result.state.lapis)
    context.setEnchantmentSeed(result.state.seed)
    context.playEnchantCueAtPlayer()
    const status = appliedEnchantmentsText(offer)
    context.setEnchantingStatus(status)
    context.documentBody.setAttribute('data-enchanting-result', status)
    context.markSessionDirty()
    renderPlayerUi()
  }
  const stationMode = (): 'anvil' | 'enchanting' | undefined => {
    const mode = context.getInventoryMode()
    return !context.getMultiplayer() && (mode === 'anvil' || mode === 'enchanting') ? mode : undefined
  }
  const stationSlotOf = (source: EventTarget | null): 0 | 1 | undefined => {
    if (!(source instanceof Element)) return undefined
    const mode = stationMode()
    const id = source.closest('[data-operation-target]')?.getAttribute('data-operation-target')
    if (mode === 'anvil') return id === 'primary-input' ? 0 : id === 'secondary-input' ? 1 : undefined
    if (mode === 'enchanting') return id === 'item' ? 0 : id === 'lapis' ? 1 : undefined
    return undefined
  }
  const stationInventorySlotOf = (source: EventTarget | null): number | undefined => {
    const target = targetOf(source)
    const action = target === undefined ? null : inventoryActionTarget(target)
    return action === null ? undefined : inventorySlotOf(action)
  }
  const clickFurnaceCarried = (slot: FurnaceSlotId, button: 'left' | 'right'): void => {
    const furnace = context.getActiveFurnaceState()
    const carried = inventoryInteraction.state().inventoryCarried
    if (furnace === undefined || carried === undefined || slot === 'output') return
    if (slot === 'fuel' && carried.item !== 'bucket' && !VANILLA_FUEL_RULES.some((rule) => rule.fuel === carried.item)) return
    if (carriedCustomName !== undefined || carried.durability !== undefined) {
      context.setFurnaceStatus('Named or damaged items cannot be stored in the furnace')
      renderPlayerUi()
      return
    }
    const current = furnace[slot]
    if (current !== undefined && current.item !== carried.item) return
    const hand = { stack: carried, name: carriedCustomName }
    const next = clickSlot({ _tag: 'Inventory', slotIndex: 0 }, current === undefined ? undefined : { stack: current, name: undefined }, hand, button)
    if (next === undefined || next.slot === undefined || next.slot.name !== undefined || next.hand?.stack.item !== carried.item && next.hand !== undefined) return
    if (!context.updateActiveFurnaceState({ ...furnace, [slot]: next.slot.stack })) return
    carriedCustomName = next.hand?.name
    inventoryInteraction.holdInventoryStack(next.hand?.stack)
    completeInventoryAction()
  }
  const quickMoveFurnaceSlot = (slot: FurnaceSlotId): void => {
    const furnace = context.getActiveFurnaceState()
    const stack = furnace?.[slot]
    if (furnace === undefined || stack === undefined || inventoryInteraction.state().inventoryCarried !== undefined) return
    const item = { stack, name: undefined }
    const targets = [...MAIN_INDICES, ...HOTBAR_INDICES].map((slotIndex) => ({ target: slotIndex, content: inventoryContentAt(slotIndex) }))
    const steps = quickMoveSteps(item, targets)
    const count = steps.reduce((sum, step) => sum + step.count, 0)
    if (count === 0 || !context.updateActiveFurnaceState({ ...furnace, [slot]: withCount(item, stack.count - count)?.stack })) return
    if (!writeContents(steps.map(({ target, result }) => [{ _tag: 'Inventory', slotIndex: target }, result] as const))) {
      context.updateActiveFurnaceState(furnace)
      return
    }
    if (slot === 'output') awardFurnaceOutput(stack.item, count)
    completeInventoryAction()
  }
  const clickStationSlot = (index: 0 | 1, button: 'left' | 'right' = 'left'): void => {
    const mode = stationMode()
    if (mode === undefined) return
    const carried = inventoryInteraction.state().inventoryCarried
    const hand = carried === undefined ? undefined : { stack: carried, name: carriedCustomName }
    const next = clickWorkstationSlot(mode, index, workstationInputs[index], hand, button)
    if (next === undefined) return
    setWorkstationInput(index, next.slot)
    carriedCustomName = next.hand?.name
    inventoryInteraction.holdInventoryStack(next.hand?.stack)
    completeInventoryAction()
  }
  const quickMoveStationInput = (index: 0 | 1): void => {
    const item = workstationInputs[index]
    if (item === undefined) return
    const targets = [...MAIN_INDICES, ...HOTBAR_INDICES].map((slotIndex) => ({ target: slotIndex, content: inventoryContentAt(slotIndex) }))
    const steps = quickMoveSteps(item, targets)
    if (steps.length === 0) return
    if (!writeContents(steps.map(({ target, result }) => [{ _tag: 'Inventory', slotIndex: target }, result] as const))) return
    const remaining = withCount(item, item.stack.count - steps.reduce((sum, step) => sum + step.count, 0))
    setWorkstationInput(index, remaining, remaining === undefined)
    completeInventoryAction()
  }
  const quickMoveToStation = (slotIndex: number): void => {
    const mode = stationMode()
    const item = inventoryContentAt(slotIndex)
    if (mode === undefined || item === undefined) return
    const index: 0 | 1 = mode === 'enchanting'
      ? item.stack.item === 'lapis_lazuli' ? 1 : 0
      : workstationInputs[0] === undefined ? 0 : 1
    if (mode === 'anvil' && workstationInputs[index] !== undefined) return
    if (mode === 'enchanting' && index === 0 && workstationInputs[0] !== undefined) return
    if (mode === 'enchanting' && index === 1 && workstationInputs[1] !== undefined) {
      const step = quickMoveSteps(item, [{ target: 1, content: workstationInputs[1] }])[0]
      if (step === undefined || !writeContents([[{ _tag: 'Inventory', slotIndex }, withCount(item, item.stack.count - step.count)]])) return
      workstationInputs[1] = step.result
      completeInventoryAction()
      return
    }
    const next = clickWorkstationSlot(mode, index, workstationInputs[index], item, 'left')
    if (next === undefined || (next.hand !== undefined && next.hand.stack.item !== item.stack.item)) return
    if (!writeContents([[{ _tag: 'Inventory', slotIndex }, next.hand]])) return
    setWorkstationInput(index, next.slot)
    completeInventoryAction()
  }
  // Each listener resolves its DOM target and calls the event's synchronous
  // methods at once, then defers the rest. The frame can close or switch the
  // screen before the deferred work runs; work for a screen that is no longer
  // shown is dropped.
  const deferForScreen = (mode: InventoryMode, work: () => void): void => {
    context.deferToFrameBoundary(() => {
      if (!context.inventoryOpen.get() || context.getInventoryMode() !== mode) return
      work()
    })
  }
  const deferUnlessDead = (mode: InventoryMode, work: () => void): void => {
    deferForScreen(mode, () => {
      if (!playerIsDead()) work()
    })
  }
  const clearHoveredSlot = (): void => {
    hoveredTarget = undefined
    hoveredChestTarget = undefined
    hoveredFurnaceSlot = undefined
    hoveredWorkstationSlot = undefined
  }
  const installInventoryListeners = (): (() => void) => {
    const removals: Array<() => void> = []
    const listen = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void): void => {
      context.inventoryParent.addEventListener(type, listener)
      removals.push(() => context.inventoryParent.removeEventListener(type, listener))
    }
    listen('input', (event) => {
      if (context.getInventoryMode() !== 'anvil' || !(event.target instanceof HTMLInputElement)) return
      if (event.target.matches('[data-operation-target="name"]')) {
        const name = event.target.value.slice(0, 50)
        deferForScreen('anvil', () => {
          context.setAnvilName(name)
          renderPlayerUi()
        })
      }
    })
    listen('click', (event) => {
      const mode = context.getInventoryMode()
      if (mode === 'creative') return
      if (stationMode() !== undefined) {
        const input = stationSlotOf(event.target)
        const slot = stationInventorySlotOf(event.target)
        const target = targetOf(event.target)
        if (input !== undefined) deferUnlessDead(mode, () => event.shiftKey ? quickMoveStationInput(input) : clickStationSlot(input))
        else if (slot !== undefined) deferUnlessDead(mode, () => {
          if (event.shiftKey) quickMoveToStation(slot)
          else {
            if (target !== undefined) activateInventoryTarget(target)
          }
        })
        else if (mode === 'anvil' && event.target instanceof Element && event.target.closest('[data-operation-target="output"]') !== null) {
          deferUnlessDead(mode, () => activateAnvilOutput(event.shiftKey))
        } else if (mode === 'enchanting' && event.target instanceof Element) {
          const id = event.target.closest('[data-operation-target]')?.getAttribute('data-operation-target')
          const offer = id === 'offer-1' ? 0 : id === 'offer-2' ? 1 : id === 'offer-3' ? 2 : undefined
          if (offer !== undefined) deferUnlessDead(mode, () => activateEnchantingOffer(offer))
        }
        return
      }
      if (mode === 'anvil') {
        const target = event.target instanceof Element
          ? event.target.closest('[data-operation-target]')?.getAttribute('data-operation-target')
          : null
        if (target === 'output') deferUnlessDead(mode, activateAnvilOutput)
        return
      }
      if (mode === 'enchanting') {
        const target = event.target instanceof Element
          ? event.target.closest('[data-operation-target]')?.getAttribute('data-operation-target')
          : null
        const slot = target === 'offer-1' ? 0 : target === 'offer-2' ? 1 : target === 'offer-3' ? 2 : undefined
        if (slot !== undefined) deferUnlessDead(mode, () => activateEnchantingOffer(slot))
        return
      }
      if (mode === 'chest') {
        if (event.target instanceof Element && event.target.closest(
          '[data-interaction-target="chest-storage-close"]',
        ) !== null) {
          deferUnlessDead(mode, () => {
            if (chestStorageCloseIntent()._tag === 'CloseRequested') setInventoryOpen(false)
          })
          return
        }
        const chestTarget = chestTargetOf(event.target)
        const move = event.shiftKey ? quickMoveChestSlot : activateChestSlot
        if (chestTarget !== undefined) deferUnlessDead(mode, () => move(chestTarget))
        return
      }
      if (mode === 'furnace') {
        const furnaceTarget = furnaceTargetOf(event.target)
        const target = targetOf(event.target)
        const inventorySlot = stationInventorySlotOf(event.target)
        if (furnaceTarget !== undefined) deferUnlessDead(mode, () => {
          if (!context.getMultiplayer() && event.shiftKey) quickMoveFurnaceSlot(furnaceTarget)
          else if (!context.getMultiplayer() && inventoryInteraction.state().inventoryCarried !== undefined) clickFurnaceCarried(furnaceTarget, 'left')
          else activateFurnaceSlot(furnaceTarget)
        })
        else if (!context.getMultiplayer() && target !== undefined) deferUnlessDead(mode, () => {
          if (event.shiftKey) {
            const item = inventorySlot === undefined ? undefined : inventoryContentAt(inventorySlot)
            const furnace = context.getActiveFurnaceState()
            if (item === undefined || furnace === undefined || inventoryInteraction.state().inventoryCarried !== undefined) return
            const slot = Result.getOrUndefined(matchSmeltingRecipe(item.stack, furnace.station)) !== undefined ? 'input'
              : VANILLA_FUEL_RULES.some((rule) => rule.fuel === item.stack.item) ? 'fuel' : undefined
            if (slot === undefined) return
            activateInventoryTarget(target)
            clickFurnaceCarried(slot, 'left')
            if (inventoryInteraction.state().inventoryCarried !== undefined) activateInventoryTarget(target)
          } else activateInventoryTarget(target)
        })
        return
      }
      const target = targetOf(event.target)
      const actionTarget = target === undefined ? null : inventoryActionTarget(target)
      if (actionTarget !== null) {
        const kind = event.shiftKey ? 'shift-click' : 'click'
        deferUnlessDead(mode, () => dispatchInventoryAction({ kind, target: actionTarget }))
      }
    })
    listen('contextmenu', (event) => {
      const mode = context.getInventoryMode()
      if (stationMode() !== undefined) {
        const input = stationSlotOf(event.target)
        const target = targetOf(event.target)
        if (input === undefined && stationInventorySlotOf(event.target) === undefined) return
        event.preventDefault()
        deferUnlessDead(mode, () => {
          if (input !== undefined) clickStationSlot(input, 'right')
          else if (target !== undefined) activateInventoryTarget(target, 'right')
        })
        return
      }
      if (mode === 'chest') {
        const chestTarget = chestTargetOf(event.target)
        if (chestTarget === undefined) return
        event.preventDefault()
        deferUnlessDead(mode, () => activateChestSlot(chestTarget, 'right'))
        return
      }
      if (mode === 'furnace' && !context.getMultiplayer()) {
        const slot = furnaceTargetOf(event.target)
        const target = targetOf(event.target)
        if (slot === undefined && target === undefined) return
        event.preventDefault()
        deferUnlessDead(mode, () => {
          if (slot !== undefined) clickFurnaceCarried(slot, 'right')
          else if (target !== undefined) activateInventoryTarget(target, 'right')
        })
        return
      }
      if (['creative', 'furnace', 'anvil', 'enchanting'].includes(mode)) return
      const target = targetOf(event.target)
      if (target === undefined) return
      event.preventDefault()
      if (target.kind !== 'slot') return
      deferUnlessDead(mode, () => {
        if (target.region === 'armour' || target.region === 'offhand') {
          const actionTarget = inventoryActionTarget(target)
          if (actionTarget?.kind === 'equipment-slot') clickEquipmentSlot(actionTarget.slot, 'right')
        } else {
          activateInventoryTarget(target, 'right')
        }
      })
    })
    listen('pointerover', (event) => {
      const mode = context.getInventoryMode()
      hoveredWorkstationSlot = stationSlotOf(event.target)
      hoveredChestTarget = mode === 'chest' ? chestTargetOf(event.target) : undefined
      hoveredFurnaceSlot = mode === 'furnace' && !context.getMultiplayer() ? furnaceTargetOf(event.target) : undefined
      const target = mode === 'player' || mode === 'craftingTable' || (mode === 'furnace' && !context.getMultiplayer()) || stationMode() !== undefined ? targetOf(event.target) : undefined
      hoveredTarget = target === undefined ? undefined : inventoryActionTarget(target) ?? undefined
    })
    listen('pointerleave', clearHoveredSlot)
    listen('dragstart', (event) => {
      const screen = context.getInventoryMode()
      if (screen === 'chest') {
        chestDragSource = context.getMultiplayer() ? undefined : chestTargetOf(event.target)
        if (chestDragSource !== undefined) event.dataTransfer?.setData('text/plain', 'chest-item')
        return
      }
      if (screen === 'furnace' && !context.getMultiplayer()) {
        const slot = furnaceTargetOf(event.target)
        const target = targetOf(event.target)
        furnaceDragSource = slot !== undefined ? { kind: 'furnace', slot } : target !== undefined ? { kind: 'inventory', target } : undefined
        if (furnaceDragSource !== undefined) event.dataTransfer?.setData('text/plain', 'furnace-item')
        return
      }
      if (stationMode() !== undefined) {
        const input = stationSlotOf(event.target)
        const inventory = stationInventorySlotOf(event.target)
        workstationDragSource = input !== undefined ? { kind: 'input', index: input }
          : inventory !== undefined ? { kind: 'inventory', index: inventory } : undefined
        if (workstationDragSource !== undefined) event.dataTransfer?.setData('text/plain', 'workstation-item')
        return
      }
      if (context.getInventoryMode() !== 'player' && context.getInventoryMode() !== 'craftingTable') return
      const target = targetOf(event.target)
      const actionTarget = target === undefined ? null : inventoryActionTarget(target)
      if (actionTarget === null || actionTarget.kind === 'crafting-output') return
      context.setInventoryDragSource(actionTarget)
      event.dataTransfer?.setData('text/plain', 'inventory-action')
      if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = 'move'
    })
    listen('dragover', (event) => {
      if (chestDragSource !== undefined && chestTargetOf(event.target) !== undefined) { event.preventDefault(); return }
      if (furnaceDragSource !== undefined && (furnaceTargetOf(event.target) !== undefined || stationInventorySlotOf(event.target) !== undefined)) { event.preventDefault(); return }
      if (stationMode() !== undefined && workstationDragSource !== undefined) {
        if (stationSlotOf(event.target) !== undefined || stationInventorySlotOf(event.target) !== undefined) event.preventDefault()
        return
      }
      if (context.getInventoryDragSource() === undefined) return
      const target = targetOf(event.target)
      const actionTarget = target === undefined ? null : inventoryActionTarget(target)
      if (actionTarget === null || actionTarget.kind === 'crafting-output') return
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    })
    listen('drop', (event) => {
      if (chestDragSource !== undefined) {
        const source = chestDragSource
        chestDragSource = undefined
        const target = chestTargetOf(event.target)
        if (target === undefined) return
        event.preventDefault()
        deferUnlessDead('chest', () => {
          if (context.getMultiplayer() || context.getChestSelected() !== undefined || sameChestTarget(source, target)) return
          activateChestSlot(source)
          if (context.getChestSelected() !== undefined) activateChestSlot(target)
          if (context.getChestSelected() !== undefined) activateChestSlot(source)
        })
        return
      }
      if (furnaceDragSource !== undefined) {
        const source = furnaceDragSource
        furnaceDragSource = undefined
        const slot = furnaceTargetOf(event.target)
        const target = targetOf(event.target)
        if (slot === undefined && target === undefined) return
        event.preventDefault()
        deferUnlessDead('furnace', () => {
          if (inventoryInteraction.state().inventoryCarried !== undefined) return
          let extractedOutput: ItemStack | undefined
          if (source.kind === 'inventory') activateInventoryTarget(source.target)
          else {
            const furnace = context.getActiveFurnaceState()
            const stack = furnace?.[source.slot]
            if (furnace === undefined || stack === undefined) return
            const destinationIndex = target === undefined ? undefined : inventorySlotOf(inventoryActionTarget(target) ?? { kind: 'crafting-output' })
            const destination = destinationIndex === undefined ? undefined : inventoryContentAt(destinationIndex)
            if (destination !== undefined && (destination.stack.item !== stack.item || destination.name !== undefined
              || !sameEnchantments(destination.stack, stack))) return
            if (!context.updateActiveFurnaceState({ ...furnace, [source.slot]: undefined })) return
            inventoryInteraction.holdInventoryStack(stack)
            if (source.slot === 'output') extractedOutput = stack
          }
          if (slot !== undefined) clickFurnaceCarried(slot, 'left')
          else if (target !== undefined) activateInventoryTarget(target)
          if (inventoryInteraction.state().inventoryCarried !== undefined && source.kind === 'inventory') activateInventoryTarget(source.target)
          if (source.kind === 'furnace') {
            const carried = inventoryInteraction.state().inventoryCarried
            if (extractedOutput !== undefined) {
              const count = extractedOutput.count - (carried?.count ?? 0)
              if (count > 0) awardFurnaceOutput(extractedOutput.item, count)
            }
            const furnace = context.getActiveFurnaceState()
            if (carried !== undefined && furnace !== undefined && furnace[source.slot] === undefined
              && context.updateActiveFurnaceState({ ...furnace, [source.slot]: carried })) {
              inventoryInteraction.holdInventoryStack(undefined)
            }
          }
          completeInventoryAction()
        })
        return
      }
      if (stationMode() !== undefined && workstationDragSource !== undefined) {
        const source = workstationDragSource
        workstationDragSource = undefined
        const input = stationSlotOf(event.target)
        const inventory = stationInventorySlotOf(event.target)
        if (input === undefined && inventory === undefined) return
        event.preventDefault()
        const mode = context.getInventoryMode()
        const inventoryTarget = (index: number): InventoryInteractionTarget => index < HOTBAR_SIZE
          ? { kind: 'slot', region: 'hotbar', index }
          : { kind: 'slot', region: 'main', index: index - HOTBAR_SIZE }
        deferUnlessDead(mode, () => {
          if (inventoryInteraction.state().inventoryCarried !== undefined) return
          if (source.kind === 'input') clickStationSlot(source.index)
          else activateInventoryTarget(inventoryTarget(source.index))
          if (input !== undefined) clickStationSlot(input)
          else if (inventory !== undefined) activateInventoryTarget(inventoryTarget(inventory))
          if (inventoryInteraction.state().inventoryCarried !== undefined) {
            if (source.kind === 'input') clickStationSlot(source.index)
            else activateInventoryTarget(inventoryTarget(source.index))
          }
        })
        return
      }
      const source = context.getInventoryDragSource()
      context.setInventoryDragSource(undefined)
      const target = targetOf(event.target)
      const actionTarget = target === undefined ? null : inventoryActionTarget(target)
      if (source === undefined || actionTarget === null || actionTarget.kind === 'crafting-output') return
      event.preventDefault()
      deferForScreen(context.getInventoryMode(), () =>
        dispatchInventoryAction({ kind: 'drag', source, target: actionTarget }))
    })
    listen('dragend', () => {
      chestDragSource = undefined
      furnaceDragSource = undefined
      workstationDragSource = undefined
      context.setInventoryDragSource(undefined)
    })
    listen('keydown', (event) => {
      const mode = context.getInventoryMode()
      const editable = event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, textarea, select') !== null)
      if (!editable && (mode === 'player' || mode === 'creative' || mode === 'anvil' || mode === 'enchanting' || mode === 'furnace')) {
        const direction = event.key === 'ArrowLeft' ? 'left'
          : event.key === 'ArrowRight' ? 'right'
            : event.key === 'ArrowUp' ? 'up'
              : event.key === 'ArrowDown' ? 'down' : undefined
        const target = direction === undefined ? undefined : focusTargetForElement(event.target)
        if (target !== undefined && direction !== undefined && moveFocusTarget(context.inventoryParent, target, direction)) {
          if (mode === 'furnace' && !context.getMultiplayer()) {
            const focused = targetOf(context.document.activeElement)
            if (focused !== undefined) {
              context.setInventoryFocus(focused)
              renderPlayerUi()
            }
          }
          event.preventDefault()
        }
      }
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (mode === 'creative' || mode === 'anvil' || mode === 'enchanting') return
      if (mode === 'chest') {
        if (event.target instanceof Element && event.target.closest(
          '[data-interaction-target="chest-storage-close"]',
        ) !== null) {
          event.preventDefault()
          deferUnlessDead(mode, () => {
            if (chestStorageCloseIntent()._tag === 'CloseRequested') setInventoryOpen(false)
          })
          return
        }
        const chestTarget = chestTargetOf(event.target)
        if (chestTarget === undefined) return
        event.preventDefault()
        deferUnlessDead(mode, () => {
          activateChestSlot(chestTarget)
          focusRenderedTarget()
        })
        return
      }
      if (mode === 'furnace') {
        const furnaceTarget = furnaceTargetOf(event.target)
        const target = context.getMultiplayer() ? undefined : targetOf(event.target)
        if (furnaceTarget === undefined && target === undefined) return
        event.preventDefault()
        deferUnlessDead(mode, () => {
          if (furnaceTarget !== undefined) {
            if (!context.getMultiplayer() && inventoryInteraction.state().inventoryCarried !== undefined) clickFurnaceCarried(furnaceTarget, 'left')
            else activateFurnaceSlot(furnaceTarget)
          } else if (target !== undefined) activateInventoryTarget(target)
          focusRenderedTarget()
        })
        return
      }
      const target = targetOf(event.target)
      if (target === undefined) return
      event.preventDefault()
      deferUnlessDead(mode, () => {
        activateInventoryTarget(target)
        focusRenderedTarget()
      })
    })
    return () => { for (const remove of removals) remove() }
  }
  const setInventoryOpen = (open: boolean, mode: InventoryMode = 'player'): void => {
    if (open && playerIsDead()) return
    if (open && context.getBowInteractionLocked()) return
    if (!open && context.getMultiplayer() && context.inventoryOpen.get()
      && context.getInventoryMode() === 'chest' && context.getActiveChestId() !== undefined) {
      const activeChestId = context.getActiveChestId()
      if (activeChestId === undefined) return
      if (!context.sendFacilityCommand({
        _tag: 'ContainerCommand',
        containerId: activeChestId,
        action: { _tag: 'close' },
      })) {
        context.setChestStatus('Wait for the pending facility action before closing')
        context.setCloseChestOnFacilityIdle(true)
        renderPlayerUi()
        return
      }
    }
    if (open && context.tradeOpen.get()) context.closeTrade()
    if (open && context.brewingOpen.get()) context.closeBrewing()
    const previousOpen = context.inventoryOpen.get()
    const switchingMode = open && previousOpen && context.getInventoryMode() !== mode
    if (previousOpen === open && !switchingMode) return
    context.resetPrimaryAttackGesture()
    if (!open) context.clearMultiplayerInventorySelection()

    if (
      previousOpen
      && (context.getInventoryMode() === 'player' || context.getInventoryMode() === 'craftingTable')
      && (!open || switchingMode)
    ) {
      if (!context.getMultiplayer()) {
        const carried = inventoryInteraction.state().inventoryCarried
        const held = [...craftingInputs, ...(carried === undefined ? [] : [{ stack: carried, name: carriedCustomName }])]
          .filter((item): item is HeldItem => item !== undefined)
        if (!returnHeld(held)) return
        craftingInputs = []
        carriedCustomName = undefined
        inventoryInteraction.holdInventoryStack(undefined)
      }
      // A failed close keeps the carried stack in the interaction state, so the screen stays
      // open with the failure shown instead of hiding a stack the player still holds.
      if (!settledInventoryInteraction(Effect.runSync(Effect.result(inventoryInteraction.close())))) {
        renderPlayerUi()
        return
      }
      const left = inventoryInteraction.state().inventoryCarried
      if (left !== undefined && !context.getMultiplayer()) {
        overflow = [...overflow, { stack: left, name: carriedCustomName }]
        carriedCustomName = undefined
        inventoryInteraction.holdInventoryStack(undefined)
      }
    }
    if (previousOpen && !context.getMultiplayer()
      && (context.getInventoryMode() === 'anvil' || context.getInventoryMode() === 'enchanting' || context.getInventoryMode() === 'furnace')
      && (!open || switchingMode)) {
      const carried = inventoryInteraction.state().inventoryCarried
      const held = [...(context.getInventoryMode() === 'furnace' ? [] : workstationInputs), ...(carried === undefined ? [] : [{ stack: carried, name: carriedCustomName }])]
        .filter((item): item is HeldItem => item !== undefined)
      if (!returnHeld(held)) return
      workstationInputs = [undefined, undefined]
      carriedCustomName = undefined
      inventoryInteraction.holdInventoryStack(undefined)
    }

    clearHoveredSlot()
    context.inventoryOpen.set(open)
    if (previousOpen !== open) announceInventoryTransition(context.audio, previousOpen, open)
    context.inventoryParent.hidden = !open
    context.inventoryParent.setAttribute('aria-hidden', String(!open))
    context.document.body.setAttribute('data-inventory-open', String(open))
    if (open) {
      context.setInventoryMode(mode)
      const presentation = context.inventoryPresentations[mode]
      if (mode === 'player' || mode === 'craftingTable') {
        // main.ts INVENTORY_PRESENTATIONS gives the crafting modes 2x2 and 3x3 grids.
        inventoryInteraction.configureGrid(
          RecipeGridDimension(presentation.width),
          RecipeGridDimension(presentation.height),
        )
        craftingInputs = Array.from({ length: presentation.width * presentation.height }, () => undefined)
      }
      context.inventoryParent.setAttribute('aria-label', presentation.label)
      if (mode === 'furnace') {
        context.setFurnaceFocus('input')
        context.setFurnaceStatus('')
      } else if (mode === 'chest') {
        context.setChestFocus({ region: 'chest', slot: 0 })
        context.setChestSelected(undefined)
        context.setChestStatus('')
        const openedId = context.getActiveChestId()
        if (openedId !== undefined) context.containerMachineStatus.forgetDispensed(openedId)
      } else if (mode === 'anvil') {
        context.setAnvilName(context.getMultiplayer() ? context.customNames.get(String(context.getSelectedHotbarIndex())) ?? '' : '')
        context.setAnvilStatus('')
      } else if (mode === 'enchanting') {
        context.setEnchantingStatus('')
      } else {
        context.setInventoryFocus({ kind: 'slot', region: 'hotbar', index: context.getSelectedHotbarIndex() })
      }
    }
    if (!open && context.getInventoryMode() === 'chest') {
      context.setActiveChestId(undefined)
      context.setChestSelected(undefined)
      context.setChestStatus('')
    }
    renderPlayerUi()
    context.renderCrosshair()
    syncTouchControls()
    if (open) context.window.requestAnimationFrame(focusRenderedTarget)
    if (open && context.document.pointerLockElement === context.canvas) {
      context.document.exitPointerLock()
    }
  }
  // Movement, hunger exhaustion and work in progress change on every frame, so no flush can cover the newest value.
  let lastChangeGeneration = 0
  let acceptingBackgroundSaves = true
  const stopPendingSaves = (): void => {
    acceptingBackgroundSaves = false
    const timer = context.getDebounceTimer()
    if (timer !== undefined) context.clearDebounce(timer)
    context.setDebounceTimer(undefined)
  }
  const requestFlush = async (trigger: import('./qa-t1-history').SaveTrigger = 'other'): Promise<void> => {
    const historyId = context.saveHistory?.startSave(trigger)
    let success = false
    try {
      const targetGeneration = context.getDirtyGeneration()
      do {
        const save = context.saveSession()
        if (historyId !== undefined) context.saveHistory?.linkSave(historyId, trigger, save)
        await save
      } while (context.getSavedGeneration() < targetGeneration)
      if (context.getSavedGeneration() >= lastChangeGeneration) {
        context.documentBody.setAttribute('data-session-persistence', 'saved')
      }
      success = true
    } finally {
      if (historyId !== undefined) context.saveHistory?.endSave(historyId, trigger, success)
    }
  }
  const requestBackgroundFlush = (trigger: import('./qa-t1-history').SaveTrigger = 'other'): void => {
    if (!acceptingBackgroundSaves) return
    void requestFlush(trigger).catch(() => {
      // The coordinator already made the failure visible; background callers consume it.
    })
  }
  const flushDirty = (): void => {
    if (context.getDirtyGeneration() !== context.getSavedGeneration()) context.automaticSave(() => requestBackgroundFlush('debounce'))
  }
  const markSessionDirty = (change?: 'continuous'): void => {
    if (!acceptingBackgroundSaves) return
    const generation = context.getDirtyGeneration() + 1
    context.setDirtyGeneration(generation)
    if (change !== 'continuous') lastChangeGeneration = generation
    context.documentBody.setAttribute('data-session-persistence', 'dirty')
    const previousTimer = context.getDebounceTimer()
    if (previousTimer !== undefined) context.clearDebounce(previousTimer)
    context.setDebounceTimer(context.scheduleDebounce(flushDirty, context.saveDebounceMs))
  }

  return {
    placeRecipe,
    snapshotWorkstationItems,
    restoreWorkstationItems,
    inventoryInteraction,
    setInventoryOpen,
    projectedInventoryEnchantedItem,
    inventoryMeleeDamage,
    playerIsDead,
    coordinateKey,
    interactionStatus,
    syncTouchControls,
    resetTouchInput,
    presentSwimmingState,
    setFishingResult,
    renderPlayerUi,
    targetedBlock,
    bucketTargetedBlock,
    fishingEnvironmentAt,
    furnaceTargetOf,
    chestTargetOf,
    sameChestTarget,
    activateChestSlot,
    activateFurnaceSlot,
    targetOf,
    focusRenderedTarget,
    activateInventoryTarget,
    dispatchInventoryAction,
    installInventoryListeners,
    stopPendingSaves,
    swapHoveredWithHotbar,
    takeHoveredItem,
    slotCommandSettled: slotCommands.settled,
    takeOverflow,
    applyEndPortalTravels,
    useEndFeature,
    applyPlayerDamage,
    applyWorldExplosion,
    requestFlush,
    requestBackgroundFlush,
    flushDirty,
    markSessionDirty,
  }
}
