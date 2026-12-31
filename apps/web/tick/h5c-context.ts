import type { BlockPosition, DeltaTimeSecs, InterpolationFraction, MonotonicTimeSecs, Position, SimulationTick } from '@nerima-games/mc-kernel'
import type { ItemStack, Vehicle } from '@nerima-games/mc-sim'
import type { Brand, Effect, Result, Schema } from 'effect'
import type { GameplayFrameState, MobDropEvent } from '@nerima-games/mx-gameplay'

import type {
  H5aFrameInputResult,
  H5aMovementResult,
  H5aTickContext,
} from './h5a-context'
import type { MutableState } from '../mutable-state'
import type { H5bPostFrameContext, H5bPostFrameResult } from './h5b-context'
import type { MultiplayerClientApi } from '../multiplayer-client'
import type { PersistedLeverState, PersistedPortalState, PersistedVillager, SessionPosition, SessionState } from '../session-persistence'
import type { BedRespawnLocation } from '../sleep-runtime'
import type { SleepClientState } from '@nerima-games/mc-server/shared'
import type { PlatformAdapters } from '../platform-adapters'
import type { RedstoneContainerRuntime } from '../redstone-container-runtime'
import type { PlayerSettingsV1 } from '../settings'
import type { PressurePlateObservation } from '../pressure-plate-observation'
import type { ObservedItemUse } from '../observed-item-use'
import type { HostSessionOverlays } from '../entrypoints/host-session-overlays'

type Dimension = SessionState['dimension']
type EffectValue<T> = T extends Effect.Effect<infer A, infer _E, infer _R> ? A : never
type GameplayUseItemType = Exclude<ItemStack['item'], 'iron_helmet' | 'iron_chestplate' | 'iron_leggings' | 'iron_boots'>
type GameplayHoeItemType = Parameters<typeof import('@nerima-games/mx-gameplay').requestTargetedSoilTill>[4]
type GameplayIgnitionItemType = Parameters<typeof import('@nerima-games/mx-gameplay').requestTargetedItemUse>[4]
type GameplayItemType = Parameters<typeof import('@nerima-games/mx-gameplay').isPlaceableItem>[0]
type TargetedBlockFailure =
  | Result.Result.Failure<ReturnType<typeof import('@nerima-games/mc-sim').targetBlockFromPlayerPose>>
  | import('@nerima-games/mc-kernel').CoordinateConversionFailure
  | import('../owner-backed-services').OwnerBackedPlayerSyncError
type FishingEnvironmentFailure =
  | import('@nerima-games/mc-kernel').CoordinateConversionFailure
  | import('effect').Brand.BrandError
  | import('@nerima-games/mc-kernel').BlockRegistryResolutionFailure
type EndFeatureFailure =
  | import('effect').Brand.BrandError
  | import('@nerima-games/mc-kernel').BlockRegistryResolutionFailure
  | TargetedBlockFailure
  | Effect.Error<ReturnType<import('../chunk-streaming').DimensionChunkContext['chunkStore']['load']>>
  | Effect.Error<ReturnType<import('@nerima-games/mc-kernel').WorldWritePort['Service']['applyBatch']>>
  | import('@nerima-games/mc-sim').ItemStackFailure
  | import('@nerima-games/mc-sim').PlayerStorageFailure
  | import('../owner-backed-services').OwnerBackedPlayerWriteError
  | import('../owner-backed-services').OwnerBackedInventoryWriteError
type H5cInventoryMode = 'player' | 'creative' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'

type PendingItemUse =
  | { readonly kind: 'ignition'; readonly slotIndex: number; readonly heldItem: GameplayIgnitionItemType; readonly dimension: Dimension }
  | { readonly kind: 'till'; readonly slotIndex: number; readonly heldItem: GameplayHoeItemType }
  | { readonly kind: 'plant'; readonly slotIndex: number; readonly dimension: Dimension }
  | { readonly kind: 'harvest'; readonly dimension: Dimension; readonly position: SessionPosition }
  | { readonly kind: 'eat'; readonly slotIndex: number }
  | { readonly kind: 'brewing'; readonly action: 'insert'; readonly item: string }
  | { readonly kind: 'brewing'; readonly action: 'collect' | 'drink' }

export type H5cPostFrameInput = Readonly<{
  frame: H5aFrameInputResult
  movement: H5aMovementResult
  postFrame: H5bPostFrameResult
  nowSecs: MonotonicTimeSecs
  simulationTick?: SimulationTick
}>

export type H5cTickContext = {
  readonly h5a: H5aTickContext
  readonly h5b: H5bPostFrameContext
  readonly state: {
    readonly framesTotal: MutableState<number>
    readonly fpsCounter: MutableState<import('@nerima-games/mx-ui').FpsCounter>
    readonly nextFishingRoll: MutableState<number>
    readonly mountedVehicleId: MutableState<string | undefined>
    readonly activeBrewingStandAt: MutableState<SessionPosition | undefined>
    readonly brewingStatus: MutableState<string>
    readonly sleepRuntimeState: MutableState<ReturnType<typeof import('../sleep-runtime').initialSleepRuntimeState>>
    readonly respawnLocation: MutableState<BedRespawnLocation | null>
    readonly networkSleepState: MutableState<SleepClientState>
    readonly nextSleepRequest: MutableState<number>
    readonly appliedNightSkipRevision: MutableState<number | null>
    readonly multiplayerRejection: MutableState<string>
    readonly nextBlockUseRequestId: MutableState<number>
    readonly nextBlockPlacementRequestId: MutableState<number>
    readonly placementsRequested: MutableState<number>
    readonly dragonEggRewarded: MutableState<boolean>
    readonly exitPortalMaterialized: MutableState<boolean>
    readonly nextMobDropId: MutableState<number>
    readonly mobDeathMemory: MutableState<import('../experience-orbs').MobDeathMemory>
    readonly lastObservedItemUse: MutableState<ObservedItemUse | undefined>
    readonly eating: MutableState<import('./eating').Eating | undefined>
    /** Whether this tick's click was used up, so holding the button must not raise a shield. */
    readonly useSpent: MutableState<boolean>
  }
  readonly services: {
    readonly nearestVillagerForTrade: (position: SessionPosition, dimension: Dimension) => PersistedVillager | undefined
    readonly setTradeOpen: (open: boolean, villagerId?: string) => void
    readonly pickBlock: import('./pick-block').HostPickBlock
    readonly heldItemUse: import('./held-item-use').HostHeldItemUse
    readonly targetedBlock: () => Effect.Effect<{
      readonly position: import('@nerima-games/mc-kernel').Position
      readonly adjacentPosition: import('@nerima-games/mc-kernel').Position
      readonly block: number
    } | undefined, TargetedBlockFailure>
    readonly bucketTargetedBlock: import('../player-ui-runtime').PlayerUiRuntime['bucketTargetedBlock']
    readonly fishingEnvironmentAt: (position: import('@nerima-games/mc-kernel').Position, isRaining: boolean) => Effect.Effect<{
      readonly hasWater: boolean
      readonly hasSkyAccess: boolean
      readonly isRaining: boolean
      readonly isOpenWater: boolean
    }, FishingEnvironmentFailure>
    readonly networkFishingPhase: () => 'idle' | 'waiting' | 'bite' | 'escaped'
    readonly playerSettings: () => PlayerSettingsV1
    readonly vehicleService: EffectValue<ReturnType<typeof import('@nerima-games/mc-sim').makeVehicleService>>
    readonly vehicleList: () => ReadonlyArray<Vehicle>
    readonly networkVehicles: import('../entrypoints/host-network-vehicles').HostNetworkVehicles
    /** The touch controls have no sneak button, so a touch player leaves a vehicle with use. */
    readonly touchAvailable: boolean
    readonly localVehicleOccupant: Parameters<typeof import('@nerima-games/mx-gameplay').boardVehicle>[1]
    readonly replaceVehicle: (vehicle: Vehicle) => void
    readonly multiplayerClient: Pick<
      MultiplayerClientApi,
      'sendVitalsCommand' | 'sendPortalUseCommand' | 'sendToggleLeverCommand' | 'sendEntityCommand' | 'sendFacilityCommand' | 'requestBrewing'
    >
    readonly endPortalComplete: () => boolean
    readonly useEndFeature: () => Effect.Effect<boolean, EndFeatureFailure>
    readonly renderBrewingUi: () => void
    readonly brewingService: import('@nerima-games/mc-sim').BrewingServiceApi
    readonly brewingStands: ReturnType<typeof import('../brewing-stands').makeBrewingStands>
    readonly time: EffectValue<ReturnType<typeof import('@nerima-games/mc-sim').makeTimeService>>
    readonly weather: EffectValue<ReturnType<typeof import('@nerima-games/mc-sim').makeWeatherService>>
    readonly redstoneContainerRuntime: Omit<RedstoneContainerRuntime, 'savedRedstoneOutputs'>
    readonly redstoneRuntime: PlatformAdapters['redstoneRuntime']
    readonly leverKeyOf: (lever: Pick<PersistedLeverState, 'dimension' | 'position'>) => string
    readonly asBlockPosition: (position: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>) => BlockPosition
    readonly worldWrite: import('@nerima-games/mc-kernel').WorldWritePort['Service']
    readonly streamAround: (
      ...args: Parameters<ReturnType<typeof import('../chunk-streaming').makeChunkStreaming>['streamAround']>
    ) => Effect.Effect<import('../chunk-streaming').ChunkStreamingProgress, import('../chunk-streaming').ChunkStreamingFailure>
    readonly presentWeather: (state: import('@nerima-games/mc-sim').WeatherState) => void
    readonly presentWeatherRuntime: (
      state: import('@nerima-games/mc-sim').WeatherState,
      pose: Readonly<{ readonly feetPosition: Position }>,
      nowSecs: MonotonicTimeSecs,
    ) => Effect.Effect<void, Brand.BrandError | Schema.SchemaError>
    readonly syncRenderedEntities: () => Effect.Effect<
      void,
      | import('@nerima-games/mc-kernel').CoordinateConversionFailure
      | import('@nerima-games/mc-worldgen').LightQueueUnderflowError
      | Schema.SchemaError
    >
    readonly registerPortal: (portal: PersistedPortalState) => boolean
    readonly requiredSleepRatio: number
    readonly overlays: Pick<HostSessionOverlays, 'sleep' | 'travel' | 'ending'>
    /** One simulated single-player tick, for the play-time statistic. */
    readonly recordPlayTick: () => void
    /** The player has just left the End through its exit portal. */
    readonly showFirstEnding: () => void
    readonly endDragonSnapshot: () => EffectValue<GameplayFrameState['enderDragonEncounter']['snapshot']>
    readonly adapters: Pick<
      PlatformAdapters,
      'audio' | 'endAudio' | 'getReadAudioListenerForward' | 'drainEndAudioEvents' | 'queueEndAudio' | 'placementAudio'
    >
    readonly fpsValue: Pick<HTMLElement, 'textContent'>
    readonly captionView: Pick<import('@nerima-games/mx-ui').CaptionView, 'render'>
    readonly observedMobDrops: Array<MobDropEvent & { readonly renderId: string }>
    readonly pendingItemUses: Map<string, PendingItemUse>
    readonly pendingBlockUses: Map<string, { readonly dimension: Dimension; readonly position: SessionPosition }>
    readonly pendingBlockPlacements: Map<string, {
      readonly dimension: Dimension
      readonly item: GameplayItemType
      readonly position: SessionPosition
    }>
    readonly leverStates: Map<string, PersistedLeverState>
    readonly poweredRails: Set<string>
    readonly redstoneLampTransitionLog: Map<string, Array<import('../entrypoints/host-redstone').RedstoneTransitionRecord>>
    readonly recordT1Redstone?: (event: import('../qa-t1-history').RedstoneEvent) => void
    readonly pressurePlateObservation: PressurePlateObservation
    readonly setInventoryOpen: (open: boolean, mode?: H5cInventoryMode, at?: SessionPosition) => void
    readonly isGameplayUseItemType: (item: ItemStack['item']) => item is GameplayUseItemType
    readonly isGameplayHoeItem: (item: ItemStack['item']) => item is GameplayHoeItemType
    readonly isGameplayIgnitionItem: (item: ItemStack['item']) => item is GameplayIgnitionItemType
    readonly isPlaceableGameplayItem: (item: ItemStack['item']) => item is import('@nerima-games/mx-gameplay').PlaceableItemType
  }
}

export type H5cFramePresentationInput = Readonly<{
  partialTick: InterpolationFraction
  simulationTick: SimulationTick
  /** The unclamped wall-clock frame delta (`FrameTiming.raw`); not for integration. */
  raw: DeltaTimeSecs
  nowSecs: MonotonicTimeSecs
}>

export type H5cFramePresentationContext<DebugOverlayFailure> = H5cTickContext & {
  readonly updateDebugOverlay: (rawDeltaSecs: number | undefined) => Effect.Effect<void, DebugOverlayFailure>
}

