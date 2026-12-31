import { AngleRadians, BlockId, BlockPositionKey, blockOfPlaceableItem, chunkCoordOfBlock, DimensionIdSchema, EntityId, InterpolationFraction, blockIdOf, encodeBlockState, MonotonicTimeSecs as KernelMonotonicTimeSecs, position, PositionAxis, SimulationTick, VehicleVelocityComponent, type WorldWriteBatch } from '@nerima-games/mc-kernel'
import { chunkKeyOf } from '@nerima-games/mc-render'
import { addExperience as addVitalsExperience, containerIdAt, ExperienceDelta, emptyFurnaceState, WorldCommitCoordinator, type WeatherState } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import {
  boardVehicle,
  castFishing,
  drainBlockPlacementResults,
  drainBlockStateRuleResults,
  drainBlockUseResults,
  CROP_OF_SEED,
  drainItemUseResults,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  drainMobDrops,
  drainExperienceOrbAbsorptionExecutions,
  isBucketItem,
  requestBlockPlacementCommand,
  requestFoodUse,
  requestUseEmptyMap,
  requestEnderPearlThrow,
  requestTargetedBlockPlacement,
  requestBlockUse,
  requestTargetedBlockUse,
  requestTargetedItemUse,
  requestTargetedCropPlanting,
  requestTargetedSoilTill,
  reelFishing,
  resolveTargetedBlock,
  resolveBedSleep,
  targetedRightClickRoute,
  useBrewingPotion,
  useBucket,
  type FishingRod,
  type FishingSession,
} from '@nerima-games/mx-gameplay'
import { advanceFpsCounter, captionLines } from '@nerima-games/mx-ui'
import { END_PORTAL_BLOCK } from '@nerima-games/mc-worldgen'
import { endPortalClearance } from '../end-portal-clearance'
import { enderPearlFlight } from '../ender-pearl-landing'
import { standingEndCrystals } from '../end-crystals'
import { experienceOrbs, observeMobDeaths } from '../experience-orbs'
import { WorldId } from '@nerima-games/mx-multiplayer'
import { hostHeldSlotIndex } from '../held-tool-inventory'
import { awaitsPortalExit } from '../multiplayer-portal-walk'
import { useAimedBlock } from './block-use'
import { advanceEating, isDrinkableItem, isFoodItem, startEating } from './eating'

import { excludeReservedPlacementConsumptions } from '../placement-consumption'
import { advanceFurnaceRuntime } from '../furnace-runtime'
import { blockReachFor } from '../block-reach'
import { targetsInteractiveBlock } from '../block-screen-target'
import { requestPlacementFromSelectedSlot } from '../player-experience'
import {
  advanceSleep,
  enterSleep,
  initialSleepRuntimeState,
  isDangerNearby,
  leaveSleep,
  reconcileSleepers,
  requiredSleeperCount,
} from '../sleep-runtime'
import { SLEEP_SECS } from '../entrypoints/host-session-overlays'
import {
  matchRuntimeWitherSummon,
  queueSleepCommand,
  summonRuntimeWither,
  type SleepCommand,
} from '@nerima-games/mc-server/shared'
import { REDSTONE_PLACEMENT_ITEMS } from '../qa-fixtures'
import { playAudioEvent, playMobDeaths } from '../audio-runtime'
import type {
  H5cFramePresentationContext,
  H5cFramePresentationInput,
  H5cPostFrameInput,
  H5cTickContext,
} from './h5c-context'
import { runTickDebugOverlayFrame } from './debug-overlay-frame'
import type { PersistedVillager } from '../session-persistence'

/** Transitions kept per lamp or powered rail; a clocked one would otherwise grow its log without bound. */
export const REDSTONE_LAMP_LOG_LIMIT = 8

const PLAYER_AVATAR_ID = EntityId('mx-gameplay:player-avatar')

type Dimension = import('../session-persistence').SessionState['dimension']
type GameplayItemType = Parameters<typeof import('@nerima-games/mx-gameplay').isPlaceableItem>[0]

type TickGameplayFailure = Effect.Error<
  | ReturnType<typeof requestTargetedCropPlanting>
  | ReturnType<typeof requestTargetedSoilTill>
  | ReturnType<typeof resolveTargetedBlock>
  | ReturnType<typeof requestTargetedItemUse>
  | ReturnType<typeof requestTargetedBlockPlacement>
  | ReturnType<typeof requestTargetedBlockUse>
  | ReturnType<typeof requestEnderPearlThrow>
  | ReturnType<typeof targetedRightClickRoute>
  | H5cTickContext['services']['time']['timeOfDay']
  | H5cTickContext['h5a']['world']['entities']['snapshot']
  | ReturnType<H5cTickContext['services']['worldWrite']['applyBatch']>
  | ReturnType<H5cTickContext['services']['streamAround']>
  | ReturnType<ReturnType<H5cTickContext['h5a']['getOrCreateDimensionChunkContext']>['chunkStore']['load']>
  | ReturnType<H5cTickContext['services']['useEndFeature']>
  | ReturnType<H5cTickContext['services']['targetedBlock']>
  | ReturnType<H5cTickContext['services']['bucketTargetedBlock']>
  | ReturnType<typeof useBrewingPotion>
  | ReturnType<typeof useBucket>
  | ReturnType<H5cTickContext['services']['redstoneContainerRuntime']['applyDropperTrigger']>
  | ReturnType<H5cTickContext['services']['fishingEnvironmentAt']>
  | ReturnType<H5cTickContext['services']['brewingService']['advance']>
> | Result.Result.Failure<
  | ReturnType<H5cTickContext['h5b']['applyWorldExplosion']>
  | ReturnType<typeof matchRuntimeWitherSummon>
  | ReturnType<typeof summonRuntimeWither>
>

export const runTickPostFrameGameplay = (
  context: H5cTickContext,
  input: H5cPostFrameInput,
): Effect.Effect<void, TickGameplayFailure> => Effect.gen(function* () {
  const { frame, movement, postFrame, nowSecs } = input
  const { deltaSecs, useTriggered } = frame
  const { poseBeforeFrame, weatherBeforeFrame } = movement
  const {
    deadAfterFrame,
    dimensionChanged,
    postFramePose,
    dimensionAfterFrame,
    bowAdvance,
    groundedAfterFrame,
    playerHeals,
  } = postFrame
  const { h5a, h5b, services, state } = context
  const targeting = h5a.targeting
  // Dimension is the same closed literal union as the schema; decoding only adds its brand.
  const asDimensionId = (dimension: Dimension) => Schema.decodeUnknownSync(DimensionIdSchema)(dimension)
  const writeBlocks = (dimension: WorldWriteBatch['dimension'], edits: WorldWriteBatch['edits']) => Effect.gen(function* () {
    const coordinator = targeting.coordinator
    yield* services.worldWrite.applyBatch({
      world: coordinator.worldId,
      expectedWorldRevision: yield* coordinator.revision,
      dimension,
      expectedDimensionRevision: yield* coordinator.dimensionRevision(dimension),
      edits,
    })
  })
  const {
    world,
    entityManager,
    playerApi,
    currentChunkStore,
    blockPosition,
    gameplayState,
    multiplayer,
    isCreativeMode,
    setBrewingOpen,
    markSessionDirty,
    setFishingResult,
    canvas,
    currentChunkContext,
    vehicleById,
    getOrCreateDimensionChunkContext,
    furnaceStates,
    pendingFurnaceAdvances,
    deferredFurnaceAdvanceSecs,
  } = h5a
  const blockReach = blockReachFor(isCreativeMode)
  // Targeted blocks and store readings come from the kernel registry.
  const typeOfBlock = (id: number) => Result.getOrThrow(h5a.blockTypeOfId(BlockId(id)))
  const {
    applyPlayerDamage,
    applyWorldExplosion,
    endDragonPosition,
    spawnDroppedItems,
    furnaceKeyOf,
    isLegacyGameplayItemType,
    inventoryMode,
    renderPlayerUi,
    dimensionContexts,
  } = h5b
  const endDragonWorldPosition = () => {
    const at = endDragonPosition()
    return position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z))
  }
  const {
    nearestVillagerForTrade,
    setTradeOpen,
    setInventoryOpen,
    targetedBlock,
    bucketTargetedBlock,
    fishingEnvironmentAt,
    networkFishingPhase,
    vehicleService,
    vehicleList,
    networkVehicles,
    touchAvailable,
    localVehicleOccupant,
    replaceVehicle,
    multiplayerClient,
    endPortalComplete,
    useEndFeature,
    renderBrewingUi,
    brewingService,
    brewingStands,
    time,
    weather,
    redstoneContainerRuntime,
    redstoneRuntime,
    leverKeyOf,
    asBlockPosition,
    streamAround,
    presentWeather,
    registerPortal,
    requiredSleepRatio,
    overlays,
    recordPlayTick,
    showFirstEnding,
    endDragonSnapshot,
    adapters,
    observedMobDrops,
    pendingItemUses,
    pendingBlockUses,
    pendingBlockPlacements,
    leverStates,
    poweredRails,
    redstoneLampTransitionLog,
    isGameplayUseItemType,
    isGameplayHoeItem,
    isGameplayIgnitionItem,
    isPlaceableGameplayItem,
  } = services
  const {
    sendEntityCommand,
    sendPortalUseCommand,
    sendToggleLeverCommand,
    sendFacilityCommand,
  } = multiplayerClient
  const {
    containerIdForStorageBlock,
    applyHopperTransfer,
    observeHopper,
    applyDispenserTrigger,
    applyDropperTrigger,
    applyPoweredPistonTransition,
  } = redstoneContainerRuntime
  const { endAudio, queueEndAudio, placementAudio } = adapters
  const { state: h5aState } = h5a
  const { state: h5bState } = h5b
  const increment = (reference: { readonly get: () => number; readonly set: (value: number) => void }): void => {
    reference.set(reference.get() + 1)
  }
  const takeThenIncrement = (reference: { readonly get: () => number; readonly set: (value: number) => void }): number => {
    const current = reference.get()
    reference.set(current + 1)
    return current
  }

  // A new press replaces the one being timed; only the item-use branch below starts a meal.
  if (useTriggered) state.eating.set(undefined)

  const dismountVehicle = (): void => {
    const mountedVehicleId = state.mountedVehicleId.get()
    if (mountedVehicleId === undefined) return
    const vehicle = vehicleById(mountedVehicleId)
    if (vehicle?.occupant === localVehicleOccupant) Effect.runSync(vehicleService.dismount(vehicle.id, localVehicleOccupant))
    state.mountedVehicleId.set(undefined)
    markSessionDirty()
  }
  const sneakHeld = frame.held('sneak') > 0
  if (sneakHeld && !deadAfterFrame) dismountVehicle()
  if (sneakHeld || deadAfterFrame) networkVehicles.leave()
  networkVehicles.settle(deadAfterFrame)
  if (!sneakHeld && !deadAfterFrame && !dimensionChanged) {
    networkVehicles.drive(frame.held('moveForward') - frame.held('moveBackward'), nowSecs)
  }

  let nearbyVillager: PersistedVillager | undefined
  try {
    nearbyVillager = !deadAfterFrame && !dimensionChanged && useTriggered
      ? nearestVillagerForTrade(postFramePose.feetPosition, currentChunkContext().dimension)
      : undefined
  } catch (error) {
    console.warn('Unable to resolve nearby villager for interaction', error)
  }
  let useSpent = nearbyVillager !== undefined || bowAdvance.capturedUse
  if (nearbyVillager !== undefined && !bowAdvance.capturedUse) {
    setTradeOpen(true, nearbyVillager.id)
  }

  if (
    nearbyVillager === undefined
    && !deadAfterFrame
    && useTriggered
    && !bowAdvance.capturedUse
  ) {
    let usedSpecialItem = false
    const fishingStorage = Effect.runSync(world.inventory.storageSnapshot)
    const fishingHeld = fishingStorage.inventory.slots[h5aState.selectedHotbarIndex.get()]
    const fishingDurability = fishingStorage.inventoryDurability[h5aState.selectedHotbarIndex.get()]
    const specialInventory = Effect.runSync(world.inventory.snapshot)
    const heldSlotIndex = hostHeldSlotIndex(h5aState.selectedHotbarIndex.get())
    const specialSelected = heldSlotIndex === undefined ? undefined : specialInventory.slots[heldSlotIndex]
    const specialItemYieldsToBlock = !sneakHeld
      && specialSelected !== undefined
      && (specialSelected.item === 'ender_pearl' || isBucketItem(specialSelected.item))
      && (yield* targetsInteractiveBlock(currentChunkStore, targeting, postFramePose, blockReach, multiplayer === undefined))
    let currentFishingSession: FishingSession | undefined
    // A line already out still reels in; only a new cast gives way to a workstation.
    const rodYieldsToBlock = fishingHeld?.item === 'fishing_rod'
      && h5aState.fishingSession.get() === undefined
      && (yield* targetsInteractiveBlock(currentChunkStore, targeting, postFramePose, blockReach))
    const holdingVehicle = !sneakHeld && (specialSelected?.item === 'oak_boat' || specialSelected?.item === 'minecart')
    const vehicleTarget = holdingVehicle
      ? yield* targetedBlock()
      : undefined
    const vehicleTargetType = vehicleTarget === undefined ? undefined : typeOfBlock(vehicleTarget.block)
    const vehicleYieldsToBlock = holdingVehicle
      && (vehicleTargetType === 'lever'
        || (multiplayer === undefined && (vehicleTargetType === 'stone_button'
          || vehicleTargetType === 'repeater' || vehicleTargetType === 'comparator'))
        || ((multiplayer === undefined || (vehicleTargetType !== 'door' && vehicleTargetType !== 'door_open'))
          && (yield* targetsInteractiveBlock(currentChunkStore, targeting, postFramePose, blockReach))))
    if (
      multiplayer !== undefined
      && h5aState.multiplayerHandshakeComplete.get()
      && (h5aState.fishingSession.get() !== undefined || (fishingHeld?.item === 'fishing_rod' && !rodYieldsToBlock))
    ) {
      sendEntityCommand({ _tag: 'FishingCommand', action: networkFishingPhase() === 'idle' ? 'cast' : 'reel' })
      usedSpecialItem = true
    } else if ((currentFishingSession = h5aState.fishingSession.get()) !== undefined) {
      const result = reelFishing(currentFishingSession)
      Effect.runSync(world.inventory.damageAt(
        { _tag: 'Inventory', slotIndex: h5aState.selectedHotbarIndex.get() },
        1,
      ))
      if (result._tag === 'Caught') {
        Effect.runSync(world.inventory.add(result.loot.item, result.loot.count))
        setFishingResult(`caught-${result.loot.item}`)
      } else {
        setFishingResult(result._tag === 'ReeledTooEarly' ? 'too-early' : 'too-late')
      }
      h5aState.fishingSession.set(undefined)
      h5aState.fishingWater.set(undefined)
      document.body.setAttribute('data-fishing-phase', 'idle')
      markSessionDirty()
      renderPlayerUi()
      usedSpecialItem = true
    } else if (
      !rodYieldsToBlock &&
      fishingHeld?.item === 'fishing_rod' &&
      fishingDurability !== null &&
      fishingDurability !== undefined
    ) {
      const target = yield* targetedBlock()
      const dimension = Effect.runSync(playerApi.dimension)
      const environment = target === undefined
        ? { hasWater: false, hasSkyAccess: false, isRaining: false, isOpenWater: false }
        : yield* fishingEnvironmentAt(
            target.position,
            weatherBeforeFrame.weather === 'rain' || weatherBeforeFrame.weather === 'thunder',
          )
      const serial = takeThenIncrement(state.nextFishingRoll)
      const cast = castFishing({
        ...fishingHeld,
        item: 'fishing_rod',
        durability: fishingDurability,
      } satisfies FishingRod, environment, {
        wait: ((serial * 37) % 997) / 997,
        category: ((serial * 101) % 997) / 997,
        item: ((serial * 211) % 997) / 997,
      })
      if (cast._tag === 'Cast' && target !== undefined) {
        h5aState.fishingSession.set(cast.session)
        h5aState.fishingWater.set({ dimension, position: target.position })
        setFishingResult('cast')
      } else {
        setFishingResult(cast._tag === 'NoWater' ? 'no-water' : 'invalid-rod')
      }
      usedSpecialItem = true
    }
    const riding = state.mountedVehicleId.get() !== undefined || networkVehicles.ridden() !== undefined
    if (!usedSpecialItem && touchAvailable && riding) {
      dismountVehicle()
      networkVehicles.leave()
      usedSpecialItem = true
    } else if (!usedSpecialItem && !sneakHeld && !riding) {
      const pose = Effect.runSync(playerApi.pose)
      const nearbyVehicle = vehicleList()
        .filter((vehicle) => vehicle.dimension === currentChunkContext().dimension && vehicle.occupant === undefined)
        .map((vehicle) => ({ vehicle, distance: Math.hypot(
          vehicle.position.x - pose.feetPosition.x,
          vehicle.position.y - pose.feetPosition.y,
          vehicle.position.z - pose.feetPosition.z,
        ) }))
        .filter(({ distance }) => distance <= 2)
        .sort((left, right) => left.distance - right.distance)[0]
      if (nearbyVehicle !== undefined) {
        const boarded = boardVehicle(nearbyVehicle.vehicle, localVehicleOccupant, nearbyVehicle.distance)
        if (boarded.occupant !== undefined) Effect.runSync(vehicleService.mount(boarded.id, localVehicleOccupant))
        state.mountedVehicleId.set(String(boarded.id))
        usedSpecialItem = true
      } else {
        usedSpecialItem = networkVehicles.board(pose.feetPosition)
      }
    }
    if (!usedSpecialItem && multiplayer === undefined && heldSlotIndex !== undefined) {
      usedSpecialItem = yield* context.services.heldItemUse.useOnAnimal(heldSlotIndex)
    }
    if (!usedSpecialItem && !specialItemYieldsToBlock && specialSelected?.item === 'ender_pearl') {
      dismountVehicle()
      if (multiplayer !== undefined) {
        const throwPearl = (): void => sendEntityCommand({ _tag: 'EnderPearlCommand' })
        if (!networkVehicles.leave(throwPearl)) throwPearl()
      } else {
        const pose = Effect.runSync(playerApi.pose)
        const horizontal = Math.cos(pose.pitchRadians)
        const flight = yield* enderPearlFlight(currentChunkStore, pose.feetPosition, {
          x: -Math.sin(pose.yawRadians) * horizontal,
          y: Math.sin(pose.pitchRadians),
          z: -Math.cos(pose.yawRadians) * horizontal,
        })
        increment(h5aState.nextItemUseRequestId)
        yield* requestEnderPearlThrow(gameplayState, {
          requestId: `item-use-${String(h5aState.nextItemUseRequestId.get())}`,
          inventory: {
            mode: isCreativeMode ? 'creative' : 'survival',
            slotIndex: h5aState.selectedHotbarIndex.get(),
          },
          dirX: flight.direction.x,
          dirY: flight.direction.y,
          dirZ: flight.direction.z,
          hitDistance: flight.distance,
        })
        markSessionDirty()
        renderPlayerUi()
      }
      usedSpecialItem = true
    }
    if (!usedSpecialItem && !specialItemYieldsToBlock && specialSelected !== undefined && isBucketItem(specialSelected.item)) {
      if (multiplayer !== undefined && h5aState.multiplayerHandshakeComplete.get()) {
        sendEntityCommand({ _tag: 'BucketUseCommand' })
        usedSpecialItem = true
      } else {
        const target = specialSelected.item === 'bucket'
          ? yield* bucketTargetedBlock()
          : yield* targetedBlock()
        if (target !== undefined) {
          const dimension = Effect.runSync(playerApi.dimension)
          // The player storage owner is the inventory's only store, so the
          // bucket exchange commits to it and the block in one coordinator
          // commit; the inventory view reloads from the owner afterwards.
          const result = yield* useBucket(
            targeting.coordinator,
            currentChunkStore,
            gameplayState.fluidFrontier,
            {
              activeDimension: dimension,
              targetDimension: dimension,
              position: (specialSelected.item === 'bucket'
                ? blockPosition(target.position.x, target.position.y, target.position.z)
                : blockPosition(target.adjacentPosition.x, target.adjacentPosition.y, target.adjacentPosition.z)),
              heldItem: specialSelected.item,
              playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
            },
          )
          document.body.setAttribute('data-bucket-result', result._tag)
          usedSpecialItem = result._tag !== 'WrongTarget'
          if (result._tag === 'Collected' || result._tag === 'Placed') {
            markSessionDirty()
            renderPlayerUi()
          }
        }
      }
    }
    if (!usedSpecialItem && !vehicleYieldsToBlock && specialSelected !== undefined
      && (specialSelected.item === 'oak_boat' || specialSelected.item === 'minecart')) {
      if (multiplayer !== undefined && h5aState.multiplayerHandshakeComplete.get()) {
        sendEntityCommand({ _tag: 'VehicleUseCommand' })
      } else {
        const target = yield* targetedBlock()
        if (target !== undefined) {
          const type = specialSelected.item === 'oak_boat' ? 'boat' : 'minecart'
          const item = specialSelected.item
          // A boat aimed at open water must land AT the water block's
          // own cell, not the empty cell adjacent to whichever face was
          // hit — the same reason a minecart lands at the rail's own
          // cell rather than beside it. mx-gameplay's vehicle-frame.ts
          // (`waterAt`) reads whether the BOAT'S OWN cell (or the one
          // above it) is water to decide propulsion; a boat commonly
          // gets placed by aiming down at open water, which hits the
          // water block's TOP face, and `target.adjacentPosition` for a
          // top-face hit is one cell ABOVE the water — never detected as
          // in-water, so the boat only ever gets stepBoat's 15% off-water
          // crawl (~0.05 blocks/sec measured) no matter how it is
          // driven. Landed via a QA-seeded pool and the SAME real
          // right-click placement path in e2e/boat-water.e2e.ts before
          // this fix: placed at water's own y+1, terminal speed 0.048.
          const at = (
            (type === 'minecart' && (typeOfBlock(target.block) === 'rail' || typeOfBlock(target.block) === 'powered_rail'))
            || (type === 'boat' && typeOfBlock(target.block) === 'water')
          )
            ? target.position
            : target.adjacentPosition
          const removed = Effect.runSync(world.inventory.removeAt(h5aState.selectedHotbarIndex.get(), item, 1))
          if (removed._tag === 'Removed') {
            const spawned = Effect.runSync(vehicleService.spawn(
              type,
              Effect.runSync(playerApi.dimension),
              position(PositionAxis(at.x + 0.5), PositionAxis(at.y), PositionAxis(at.z + 0.5)),
              AngleRadians(poseBeforeFrame.yawRadians),
            ))
            replaceVehicle({
              ...spawned,
              velocity: { x: VehicleVelocityComponent(0), y: VehicleVelocityComponent(0), z: VehicleVelocityComponent(type === 'minecart' ? -0.25 : 0) },
            })
            document.body.setAttribute('data-vehicle-result', `placed-${type}`)
            markSessionDirty()
            renderPlayerUi()
          }
        }
      }
      usedSpecialItem = true
    }
    const portalTarget = !usedSpecialItem && multiplayer !== undefined && h5aState.multiplayerHandshakeComplete.get()
      ? yield* targetedBlock()
      : undefined
    const portalBlock = portalTarget === undefined ? undefined : typeOfBlock(portalTarget.block)
    const usedMultiplayerPortal = portalTarget !== undefined
      && (portalBlock === 'end_portal' || portalBlock === 'nether_portal')
      && !awaitsPortalExit(yield* Ref.get(gameplayState.portalDwell))
      && sendPortalUseCommand(
        portalTarget.position,
        portalBlock === 'end_portal' ? 'EndPortalUseCommand' : 'NetherPortalUseCommand',
      )
    if (usedMultiplayerPortal) dismountVehicle()
    const usedMultiplayerLever = portalTarget !== undefined
      && typeOfBlock(portalTarget.block) === 'lever'
    if (usedMultiplayerLever) sendToggleLeverCommand(portalTarget.position)
    const shouldAttemptEndFeature = currentChunkContext().dimension === 'end'
      || endPortalComplete()
      || specialSelected?.item === 'eye_of_ender'
    let usedEndFeature = usedSpecialItem || usedMultiplayerPortal
    if (!usedEndFeature && shouldAttemptEndFeature) {
      const endTarget = state.mountedVehicleId.get() === undefined ? undefined : yield* targetedBlock()
      if (endTarget !== undefined && typeOfBlock(endTarget.block) === 'end_portal') dismountVehicle()
      const result = yield* Effect.result(useEndFeature())
      if (Result.isFailure(result)) console.warn('Unable to use End feature', result.failure)
      usedEndFeature = yield* Effect.fromResult(result)
    }
    const brewingTarget = usedEndFeature || usedMultiplayerLever ? undefined : yield* targetedBlock()
    const opensBrewing = brewingTarget !== undefined && typeOfBlock(brewingTarget.block) === 'brewing_stand'
    const routeResult = usedEndFeature || usedMultiplayerLever || opensBrewing
      ? undefined
      : yield* targetedRightClickRoute(currentChunkStore, postFramePose, blockReach)
    const route = routeResult !== undefined && 'kind' in routeResult ? routeResult : undefined
    useSpent = true
    if (usedEndFeature || usedMultiplayerLever) {
      renderPlayerUi()
    } else if (opensBrewing) {
      let canOpen = true
      if (multiplayer === undefined && brewingTarget !== undefined) {
        const pending = [...pendingItemUses.values()].some((use) => use.kind === 'brewing' && use.action !== 'drink')
        if (pending) canOpen = false
        else {
          const bound = yield* Effect.result(brewingStands.bind(currentChunkContext().dimension, brewingTarget.position, brewingService, targeting.coordinator))
          canOpen = Result.isSuccess(bound)
          if (canOpen) markSessionDirty()
          if (Result.isFailure(bound)) console.warn('Unable to open brewing stand', bound.failure)
        }
      }
      if (canOpen) {
        // A multiplayer open command names this stand, so record it first.
        if (brewingTarget !== undefined) state.activeBrewingStandAt.set({ ...brewingTarget.position })
        setBrewingOpen(true)
      }
    } else if (routeResult !== undefined && '_tag' in routeResult) {
      useSpent = false
      console.warn('Unable to route use to an unavailable block', routeResult)
    } else if (route?.kind === 'craftingTable') {
      setInventoryOpen(true, 'craftingTable')
      increment(state.nextBlockUseRequestId)
      yield* requestBlockUse(
        gameplayState,
        `block-use-${String(state.nextBlockUseRequestId.get())}`,
        blockPosition(Math.floor(route.at.x), Math.floor(route.at.y), Math.floor(route.at.z)),
      )
    } else if (route?.kind === 'anvil') {
      setInventoryOpen(true, 'anvil')
    } else if (route?.kind === 'enchantingTable') {
      setInventoryOpen(true, 'enchanting', route.at)
    } else if (route?.kind === 'bed') {
      const bedPosition = blockPosition(
        Math.floor(route.at.x),
        Math.floor(route.at.y),
        Math.floor(route.at.z),
      )
      const currentDimension = Effect.runSync(playerApi.dimension)
      if (currentDimension !== 'overworld' && multiplayer !== undefined) {
        overlays.sleep.refuse('wrong-dimension')
        document.body.setAttribute('data-sleep-result', 'unavailable')
      } else if (currentDimension !== 'overworld' && !overlays.sleep.confirmBedUse(
        `${currentDimension}:${bedPosition.x},${bedPosition.y},${bedPosition.z}`,
      )) {
        overlays.sleep.refuse('wrong-dimension')
        document.body.setAttribute('data-sleep-result', 'wrong-dimension')
      } else if (currentDimension !== 'overworld') {
        state.sleepRuntimeState.set(leaveSleep(state.sleepRuntimeState.get(), multiplayer?.query.player ?? 'local'))
        yield* writeBlocks(asDimensionId(currentDimension), [{ position: bedPosition, block: Option.getOrThrow(blockIdOf('air')) }])
        const explosion = applyWorldExplosion(
          { x: bedPosition.x + 0.5, y: bedPosition.y + 0.5, z: bedPosition.z + 0.5 },
          5,
          Math.floor(h5aState.simulationElapsedSecs.get() * 20),
          false,
        )
        if (Result.isFailure(explosion)) console.warn('Unable to apply bed explosion', explosion.failure)
        yield* Effect.fromResult(explosion)
        document.body.setAttribute(
          'data-bed-explosion-request',
          `${currentDimension}:${bedPosition.x},${bedPosition.y},${bedPosition.z}`,
        )
        document.body.setAttribute('data-sleep-result', 'exploded')
      } else {
        const hostilePositions = Effect.runSync(world.entities.snapshot).entities
          .filter((entity) => entity.kind !== 'dropped_item')
          .map((entity) => entity.feetPosition)
        const aboveBed = h5b.isGameplayBlockSolid({ x: bedPosition.x, y: bedPosition.y + 1, z: bedPosition.z })
        // The time service supplies a finite time-of-day value.
        const decision = Result.getOrThrow(resolveBedSleep({
          bedPosition,
          withinReach: true,
          obstructed: Result.isFailure(aboveBed) || aboveBed.success,
          dangerNearby: isDangerNearby(bedPosition, hostilePositions),
          dimension: currentDimension,
          timeOfDay: yield* time.timeOfDay,
          weather: Effect.runSync(weather.snapshot).weather,
        }))
        if (decision._tag === 'SleepAccepted') {
          const location = { ...decision.respawnLocation, bedPosition }
          state.respawnLocation.set(location)
          if (multiplayer === undefined) {
            state.sleepRuntimeState.set(enterSleep(state.sleepRuntimeState.get(), 'local', location))
            document.body.setAttribute('data-sleep-result', 'accepted')
          } else {
            const command: SleepCommand = {
              _tag: 'EnterSleep',
              actor: multiplayer.query.player,
              session: String(multiplayer.query.player),
              requestId: `sleep-${String(takeThenIncrement(state.nextSleepRequest))}`,
              expectedRevision: state.networkSleepState.get().revision,
              clientTick: Math.floor(performance.now()),
              bed: bedPosition,
            }
            state.networkSleepState.set(queueSleepCommand(state.networkSleepState.get(), command))
            Effect.runFork(multiplayer.transport.sendSleep({ _tag: 'SleepCommand', command }))
            document.body.setAttribute('data-sleep-result', 'pending')
          }
          markSessionDirty()
        } else {
          // A bed sets the respawn point by day too; only the night skip is refused.
          if (decision.reason === 'not-night-or-thunder' && Result.isSuccess(aboveBed) && !aboveBed.success) {
            state.respawnLocation.set({
              dimension: 'overworld',
              position: position(PositionAxis(bedPosition.x), PositionAxis(bedPosition.y + 1), PositionAxis(bedPosition.z)),
              bedPosition,
            })
            markSessionDirty()
            h5b.notify('spawnSet')
          }
          overlays.sleep.refuse(decision.reason)
          document.body.setAttribute('data-sleep-result', decision.reason)
        }
      }
    } else if (route?.kind === 'furnace') {
      const dimension = Effect.runSync(playerApi.dimension)
      const position = {
        x: Math.floor(route.at.x),
        y: Math.floor(route.at.y),
        z: Math.floor(route.at.z),
      }
      const key = furnaceKeyOf({ dimension, position })
      if (multiplayer === undefined && !furnaceStates.has(key)) {
        // The default furnace station is a supported simulation constant.
        furnaceStates.set(key, { dimension, position, state: Result.getOrThrow(emptyFurnaceState()) })
        markSessionDirty()
      }
      if (multiplayer === undefined || furnaceStates.has(key)) {
        h5bState.activeFurnaceKey.set(key)
        setInventoryOpen(true, 'furnace')
      } else {
        state.multiplayerRejection.set('Furnace is not present in the authoritative snapshot.')
      }
    } else if (route?.kind === 'storage') {
      const dimension = Effect.runSync(playerApi.dimension)
      const position = {
        x: Math.floor(route.at.x),
        y: Math.floor(route.at.y),
        z: Math.floor(route.at.z),
      }
      const id = containerIdAt(dimension, position)
      if (multiplayer !== undefined) {
        const container = Effect.runSync(world.inventory.containerSnapshot(id))
        if (container !== undefined && sendFacilityCommand({
          _tag: 'ContainerCommand',
          containerId: id,
          action: { _tag: 'open' },
        })) {
          h5bState.activeChestId.set(id)
          setInventoryOpen(true, 'chest')
        }
      } else {
        const localContainerId = containerIdForStorageBlock(dimension, position)
        if (localContainerId !== undefined) {
          h5bState.activeChestId.set(localContainerId)
          setInventoryOpen(true, 'chest')
        }
      }
    } else if (multiplayer === undefined && (yield* useAimedBlock({
      gameplayState,
      chunkStore: currentChunkStore,
      targeting,
      reach: blockReach,
      dimension: currentChunkContext().dimension,
      nextRequestId: () => {
        increment(state.nextBlockUseRequestId)
        return `block-use-${String(state.nextBlockUseRequestId.get())}`
      },
      expectLever: (requestId, position) => {
        pendingBlockUses.set(requestId, { dimension: currentChunkContext().dimension, position })
      },
      pressButton: (position) => redstoneRuntime.pressButton(asDimensionId(currentChunkContext().dimension), position),
    }))) {
      markSessionDirty()
    } else {
      useSpent = false
      const inventoryBeforeUse = Effect.runSync(world.inventory.snapshot)
      const selected = inventoryBeforeUse.slots[h5aState.selectedHotbarIndex.get()]
      let shouldAttemptPlacement = selected !== undefined
        && !isGameplayUseItemType(selected.item)
      const isFood = selected !== undefined && isFoodItem(selected.item)
      // mc-server has no planting command, so seeds that are not food stay unused in multiplayer.
      const isPlantable = selected !== undefined && CROP_OF_SEED[selected.item] !== undefined
        && (isFood || multiplayer === undefined)

      if (selected?.item === 'map' && multiplayer === undefined && heldSlotIndex !== undefined) {
        increment(h5aState.nextItemUseRequestId)
        yield* requestUseEmptyMap(gameplayState, `item-use-${String(h5aState.nextItemUseRequestId.get())}`, heldSlotIndex)
        useSpent = true
        shouldAttemptPlacement = false
      } else if (selected?.item === 'bone_meal' && multiplayer === undefined) {
        useSpent = yield* context.services.heldItemUse.useBoneMeal
        shouldAttemptPlacement = false
      } else if (selected !== undefined && isDrinkableItem(selected.item)) {
        if (route?.kind !== 'door') state.eating.set(startEating(h5aState.selectedHotbarIndex.get(), selected.item))
        shouldAttemptPlacement = false
      } else if (selected !== undefined && (isFood || isPlantable)) {
        const requestId = `item-use-${String(h5aState.nextItemUseRequestId.get() + 1)}`
        const soil = isPlantable
          ? yield* requestTargetedCropPlanting(
              gameplayState,
              currentChunkStore,
              { ...targeting, cropOwnerId: GAMEPLAY_CROPS_OWNER_ID },
              requestId,
              selected.item,
              blockReach,
            )
          : Option.none()
        if (Option.isSome(soil)) {
          increment(h5aState.nextItemUseRequestId)
          useSpent = true
          pendingItemUses.set(requestId, {
            kind: 'plant',
            slotIndex: h5aState.selectedHotbarIndex.get(),
            dimension: Effect.runSync(playerApi.dimension),
          })
        } else if (isFood && route?.kind !== 'door') {
          state.eating.set(startEating(h5aState.selectedHotbarIndex.get(), selected.item))
        }
        shouldAttemptPlacement = false
      } else if (selected !== undefined && isGameplayUseItemType(selected.item)) {
        increment(h5aState.nextItemUseRequestId)
        const requestId = `item-use-${String(h5aState.nextItemUseRequestId.get())}`
        if (
          isLegacyGameplayItemType(selected.item) &&
          isGameplayHoeItem(selected.item)
        ) {
          const target = yield* requestTargetedSoilTill(
            gameplayState,
            currentChunkStore,
            targeting,
            requestId,
            selected.item,
            blockReach,
          )
          if (Option.isSome(target)) {
            useSpent = true
            pendingItemUses.set(requestId, {
              kind: 'till',
              slotIndex: h5aState.selectedHotbarIndex.get(),
              heldItem: selected.item,
            })
          }
        } else if (
          isLegacyGameplayItemType(selected.item) &&
          isGameplayIgnitionItem(selected.item)
        ) {
          const blockTarget = yield* resolveTargetedBlock(currentChunkStore, targeting, blockReach)
          const blockReading = Option.isSome(blockTarget)
            ? Effect.runSync(currentChunkStore.getBlock(blockPosition(blockTarget.value.position.x, blockTarget.value.position.y, blockTarget.value.position.z)))
            : undefined
          if (
            multiplayer !== undefined &&
            Option.isSome(blockTarget) &&
            blockReading?._tag === 'Block' &&
            typeOfBlock(blockReading.block) === 'tnt'
          ) {
            useSpent = true
            sendEntityCommand({ _tag: 'IgniteTntCommand', at: blockTarget.value.position })
          } else {
            const target = yield* requestTargetedItemUse(
              gameplayState,
              currentChunkStore,
              targeting,
              requestId,
              selected.item,
              blockReach,
            )
            if (Option.isSome(target)) {
              useSpent = true
              pendingItemUses.set(requestId, {
                kind: 'ignition',
                slotIndex: h5aState.selectedHotbarIndex.get(),
                heldItem: selected.item,
                dimension: Effect.runSync(playerApi.dimension),
              })
            }
          }
        } else {
          shouldAttemptPlacement = true
        }
      }

      if (shouldAttemptPlacement) {
        placementAudio.request()
        const placementItems: Array<import('@nerima-games/mx-gameplay').PlaceableItemType> = []
        requestPlacementFromSelectedSlot(
          inventoryBeforeUse.slots,
          h5aState.selectedHotbarIndex.get(),
          isPlaceableGameplayItem,
          (heldItem) => { placementItems.push(heldItem) },
        )
        for (const heldItem of placementItems) {
          if (multiplayer !== undefined) {
            const target = yield* requestTargetedBlockPlacement(
              gameplayState,
              currentChunkStore,
              targeting,
              heldItem,
              blockReach,
            )
            Effect.runSync(Ref.set(gameplayState.pendingPlacements, []))
            if (Option.isSome(target)) {
              useSpent = true
              Effect.runSync(multiplayer.host.enqueueOutbound({
                _tag: 'BlockPlace',
                player: multiplayer.query.player,
                world: WorldId.make(Effect.runSync(playerApi.dimension)),
                at: target.value.adjacentPosition,
                block: heldItem,
                state: Result.getOrThrow(encodeBlockState(Option.getOrThrow(blockIdOf(blockOfPlaceableItem(heldItem))), {})),
              }))
              increment(state.placementsRequested)
              placementAudio.request(target.value.adjacentPosition)
              canvas.setAttribute('data-placements-requested', String(state.placementsRequested.get()))
            }
            continue
          }
          increment(state.nextBlockUseRequestId)
          const requestId = `block-use-${String(state.nextBlockUseRequestId.get())}`
          const target = yield* requestTargetedBlockUse(
            gameplayState,
            currentChunkStore,
            targeting,
            requestId,
            heldItem,
            blockReach,
          )
          if (Option.isSome(target)) {
            useSpent = true
            const [requested] = yield* Ref.getAndSet(gameplayState.pendingPlacements, [])
            increment(state.nextBlockPlacementRequestId)
            const placementRequestId = `block-placement-${String(state.nextBlockPlacementRequestId.get())}`
            yield* requestBlockPlacementCommand(gameplayState, {
              requestId: placementRequestId,
              positionKey: Result.getOrThrow(BlockPositionKey(`${target.value.adjacentPosition.x},${target.value.adjacentPosition.y},${target.value.adjacentPosition.z}`)),
              heldItem,
              mode: isCreativeMode ? 'creative' : 'survival',
              // Stateful blocks are placed facing the way the player aimed.
              ...(requested?.targeting === undefined ? {} : { targeting: requested.targeting }),
            })
            pendingBlockPlacements.set(placementRequestId, {
              dimension: currentChunkContext().dimension,
              item: heldItem,
              position: target.value.adjacentPosition,
            })
            increment(state.placementsRequested)
            placementAudio.request(target.value.adjacentPosition)
            canvas.setAttribute('data-placements-requested', String(state.placementsRequested.get()))
            markSessionDirty()
          }
        }
      }
    }
  }

  // Simulation time of the held use button; the vitals are read after this tick's stages.
  const eatingSlot = h5aState.selectedHotbarIndex.get()
  const meal = advanceEating(state.eating.get(), {
    holding: frame.useHeld && frame.canUse && !deadAfterFrame,
    slotIndex: eatingSlot,
    item: (yield* world.inventory.snapshot).slots[eatingSlot]?.item,
    vitals: yield* world.vitals.snapshot,
    deltaSecs,
  })
  state.eating.set(meal.eating)
  state.useSpent.set(useSpent || meal.eating !== undefined)
  if (meal.consumed !== undefined && isDrinkableItem(meal.consumed)) {
    if (multiplayer !== undefined) {
      yield* multiplayerClient.requestBrewing({ _tag: 'drink', slot: eatingSlot })
    } else {
      increment(h5aState.nextItemUseRequestId)
      const requestId = `brewing-${String(h5aState.nextItemUseRequestId.get())}`
      yield* useBrewingPotion(gameplayState, {
        requestId,
        actor: PLAYER_AVATAR_ID,
        tick: SimulationTick(yield* Ref.get(gameplayState.tickCount)),
        slotIndex: eatingSlot,
      })
      pendingItemUses.set(requestId, { kind: 'brewing', action: 'drink' })
    }
  } else if (meal.consumed !== undefined) {
    increment(h5aState.nextItemUseRequestId)
    const requestId = `item-use-${String(h5aState.nextItemUseRequestId.get())}`
    yield* requestFoodUse(gameplayState, requestId, meal.consumed, yield* world.vitals.snapshot, {
      _tag: 'Inventory', slotIndex: eatingSlot,
    })
    pendingItemUses.set(requestId, { kind: 'eat', slotIndex: eatingSlot })
  }
  if (multiplayer === undefined) {
    const advancedStands = brewingStands.advance(deltaSecs)
    if (advancedStands === 'discrete') markSessionDirty()
    else if (advancedStands === 'continuous') markSessionDirty('continuous')
    const pearlOutcomes = yield* Ref.getAndSet(gameplayState.enderPearlOutcomes, [])
    if (pearlOutcomes.length > 0) markSessionDirty()
  }
  const confirmedPlacementItems: GameplayItemType[] = []
  const reservedPlacementItems: GameplayItemType[] = []
  const confirmedSkulls: Array<{
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
  }> = []
  for (const result of Effect.runSync(drainBlockPlacementResults(gameplayState))) {
    const pending = pendingBlockPlacements.get(result.requestId)
    pendingBlockPlacements.delete(result.requestId)
    if (pending === undefined || !result.success) continue
    confirmedPlacementItems.push(pending.item)
    if (result.consumed) reservedPlacementItems.push(pending.item)
    markSessionDirty()
    if (REDSTONE_PLACEMENT_ITEMS.has(pending.item)) h5aState.redstoneDirty.set(true)
    if (pending.item === 'wither_skeleton_skull') {
      confirmedSkulls.push(pending)
    }
  }

  // Placement requests are serviced after the frame-start redstone sync.
  // Only the success outbox proves that a component now exists in the store.
  const consumedPlacements = excludeReservedPlacementConsumptions(
    Effect.runSync(Ref.getAndSet(gameplayState.consumedItems, [])),
    reservedPlacementItems,
  )
  for (const item of consumedPlacements) {
    if (isCreativeMode) {
      Effect.runSync(world.inventory.add(item, 1))
    } else {
      const selected = Effect.runSync(world.inventory.snapshot).slots[h5aState.selectedHotbarIndex.get()]
      if (selected?.item === item) {
        Effect.runSync(world.inventory.removeAt(h5aState.selectedHotbarIndex.get(), item, 1))
      }
    }
  }
  for (const pending of confirmedSkulls) {
    const context = dimensionContexts.get(pending.dimension)
    if (context === undefined) continue
    const match = yield* Effect.fromResult(matchRuntimeWitherSummon(
      pending.position,
      (cell) => {
        const reading = Effect.runSync(context.chunkStore.getBlock(blockPosition(cell.x, cell.y, cell.z)))
        return reading._tag === 'Block' ? typeOfBlock(reading.block) : undefined
      },
    ))
    if (match === undefined) continue
    yield* writeBlocks(asDimensionId(pending.dimension), match.consumedBlocks.map((position) => ({
      position: blockPosition(position.x, position.y, position.z),
      block: Option.getOrThrow(blockIdOf('air')),
    })))
    h5bState.witherRuntimeState.set(yield* Effect.fromResult(summonRuntimeWither(
      h5bState.witherRuntimeState.get(),
      pending.dimension,
      match.spawnPosition,
    )))
    markSessionDirty()
    break
  }
  placementAudio.confirm([...consumedPlacements, ...confirmedPlacementItems])
  if (consumedPlacements.some((item) => REDSTONE_PLACEMENT_ITEMS.has(item))) {
    h5aState.redstoneDirty.set(true)
  }

  // Crop-age projection, sapling growth and the block-state-rules stage append
  // one result per attempt and nothing else reads them, so they are drained
  // every frame. A failure is already settled (nothing was committed), so it is
  // reported rather than retried.
  for (const result of yield* drainBlockStateRuleResults(gameplayState)) {
    const { _tag } = result.outcome
    // The circuit reads delay and mode from these two states. A resync scans every
    // resident chunk, so crop growth and other state changes must not ask for one.
    if (result.outcome._tag === 'Applied' && result.outcome.edits.some(({ block }) => {
      const type = typeOfBlock(block)
      return type === 'repeater' || type === 'comparator'
    })) h5aState.redstoneDirty.set(true)
    if (_tag !== 'Applied' && _tag !== 'NoChange' && _tag !== 'NotApplicable') {
      console.warn('Unable to apply block-state rule', result)
    }
  }

  for (const result of Effect.runSync(drainBlockUseResults(gameplayState))) {
    const pending = pendingBlockUses.get(result.requestId)
    pendingBlockUses.delete(result.requestId)
    if (
      pending !== undefined &&
      result.success &&
      result.outcome._tag === 'ToggleLever' &&
      result.outcome.position.x === pending.position.x &&
      result.outcome.position.y === pending.position.y &&
      result.outcome.position.z === pending.position.z
    ) {
      const key = leverKeyOf(pending)
      leverStates.set(key, {
        dimension: pending.dimension,
        position: pending.position,
        active: !(leverStates.get(key)?.active ?? false),
      })
      h5aState.redstoneDirty.set(true)
      markSessionDirty()
    }
  }

  if (multiplayer === undefined) {
    const logRedstoneTransition = (key: string, lit: boolean, writtenBlock: BlockId | null): void => {
      redstoneLampTransitionLog.set(key, [
        ...(redstoneLampTransitionLog.get(key) ?? []).slice(1 - REDSTONE_LAMP_LOG_LIMIT),
        { lit, writtenBlock, atSecs: h5aState.simulationElapsedSecs.get() },
      ])
    }
    for (const transition of Effect.runSync(redstoneRuntime.drainLampTransitions)) {
      const context = dimensionContexts.get(transition.dimension as Dimension)
      if (context === undefined) continue
      const lampPosition = asBlockPosition(transition.position)
      yield* writeBlocks(transition.dimension, [{
        position: lampPosition,
        block: transition.lit ? Option.getOrThrow(blockIdOf('redstone_lamp_lit')) : Option.getOrThrow(blockIdOf('redstone_lamp')),
      }])
      const confirmedRead = Effect.runSync(context.chunkStore.getBlock(lampPosition))
      if (input.simulationTick !== undefined) services.recordT1Redstone?.({ tick: input.simulationTick, dimension: transition.dimension, position: transition.position, lit: transition.lit })
      const transitionKey = leverKeyOf({ dimension: transition.dimension as Dimension, position: transition.position })
      logRedstoneTransition(transitionKey, transition.lit, confirmedRead._tag === 'Block' ? confirmedRead.block : null)
      markSessionDirty()
    }
    for (const transition of Effect.runSync(redstoneRuntime.drainPistonTransitions)) {
      applyPoweredPistonTransition(transition)
    }
    const triggerEvents = Effect.runSync(redstoneRuntime.drainTriggerEvents)
    for (const event of triggerEvents) {
      canvas.setAttribute(
        'data-redstone-trigger',
        `${event.kind}:${event.dimension}:${event.position.x},${event.position.y},${event.position.z}`,
      )
      if (event.kind === 'dispenser') {
        yield* applyDispenserTrigger(event.dimension as Dimension, event.position)
      } else if (event.kind === 'dropper') {
        yield* applyDropperTrigger(event.dimension as Dimension, event.position)
      }
      markSessionDirty()
    }
    const hopperEvents = Effect.runSync(redstoneRuntime.drainHopperTransferEvents)
    for (const event of hopperEvents) {
      observeHopper(event.dimension as Dimension, event.position, event.powered)
      yield* applyHopperTransfer(event.dimension as Dimension, event.position, event)
    }
    if (triggerEvents.length + hopperEvents.length > 0 && h5aState.inventoryOpen.get() && inventoryMode() === 'chest') {
      renderPlayerUi()
    }
    for (const transition of Effect.runSync(redstoneRuntime.drainPoweredComponentTransitions)) {
      const context = dimensionContexts.get(transition.dimension as Dimension)
      if (context === undefined) continue
      const key = leverKeyOf({
        dimension: transition.dimension as Dimension,
        position: transition.position,
      })
      if (transition.kind === 'door') {
        // Writing the block alone would reset which way the door faces and which half it is.
        const door = yield* context.chunkStore.getBlockWithState(asBlockPosition(transition.position))
        // The circuit also reports a powered door the first time it sees it, and that door may be open already.
        if (transition.powered && door._tag === 'Block' && door.block === Option.getOrThrow(blockIdOf('door_open'))) continue
        // `door_open` is open by identity and has no `open` property.
        const { open: _, ...kept } = (door._tag === 'Block' ? door.state : undefined) ?? {}
        yield* writeBlocks(transition.dimension, [{
          position: asBlockPosition(transition.position),
          block: transition.powered ? Option.getOrThrow(blockIdOf('door_open')) : Option.getOrThrow(blockIdOf('door')),
          state: transition.powered ? kept : { ...kept, open: false },
        }])
      } else if (transition.kind === 'powered-rail') {
        if (transition.powered) poweredRails.add(key)
        else poweredRails.delete(key)
        logRedstoneTransition(key, transition.powered, null)
        canvas.setAttribute('data-powered-rail', `${key}:${String(transition.powered)}`)
      }
      markSessionDirty()
    }
  }

  // Portal stages can replace both dimension and pose. Stream and present
  // only after the frame so the renderer never meshes the destination pose
  // against the source dimension's store.
  // End travel moves the player inside this stage, after `dimensionChanged` was read.
  const arrivedDimension = currentChunkContext().dimension
  if (multiplayer === undefined) recordPlayTick()
  if (multiplayer === undefined && !deadAfterFrame && (dimensionChanged || arrivedDimension !== dimensionAfterFrame)) {
    const { feetPosition } = yield* playerApi.pose
    // A respawn between frames leaves no other dimension to go back to.
    const departure = movement.dimensionBeforeFrame === arrivedDimension
      ? undefined
      : { pose: movement.poseBeforeFrame, dimension: movement.dimensionBeforeFrame }
    overlays.travel.begin({ destination: arrivedDimension, x: feetPosition.x, z: feetPosition.z, departure })
    if (movement.dimensionBeforeFrame === 'end' && arrivedDimension === 'overworld') showFirstEnding()
    const riddenVehicleId = state.mountedVehicleId.get()
    const riddenVehicle = riddenVehicleId === undefined ? undefined : vehicleById(riddenVehicleId)
    if (riddenVehicle?.occupant === localVehicleOccupant) {
      yield* Effect.orDie(vehicleService.dismount(riddenVehicle.id, localVehicleOccupant))
    }
    state.mountedVehicleId.set(undefined)
  } else {
    yield* streamAround(
      currentChunkContext(),
      postFramePose.feetPosition.x,
      postFramePose.feetPosition.z,
      undefined,
      1,
    )
  }
  const portalDwell = yield* Ref.get(gameplayState.portalDwell)
  overlays.travel.portalWait(portalDwell._tag === 'Standing' ? portalDwell.dwelledSecs : undefined)
  canvas.setAttribute(
    'data-player-feet',
    `${postFramePose.feetPosition.x.toFixed(2)},${postFramePose.feetPosition.y.toFixed(2)},${postFramePose.feetPosition.z.toFixed(2)}`,
  )
  canvas.setAttribute('data-player-grounded', String(groundedAfterFrame))

  const weatherAdvanced = Effect.runSync(Ref.get(gameplayState.weatherAdvanced))
  if (weatherAdvanced !== undefined) {
    Effect.runSync(weather.applyTransition(weatherAdvanced))
    presentWeather(weatherAdvanced)
    if (weatherAdvanced.weather !== weatherBeforeFrame.weather) markSessionDirty()
  }
  const localSleepPlayerId = String(multiplayer?.query.player ?? 'local')
  const connectedSurvivalPlayers = new Set<string>([
    localSleepPlayerId,
    ...[...(multiplayer?.players.keys() ?? [])].map(String),
  ])
  const leavesBed = overlays.sleep.takeWakeRequest() || deadAfterFrame || dimensionChanged
  if (multiplayer === undefined && leavesBed) {
    state.sleepRuntimeState.set(leaveSleep(state.sleepRuntimeState.get(), localSleepPlayerId))
  } else if (multiplayer !== undefined && leavesBed && state.networkSleepState.get().sleepers.has(multiplayer.query.player)) {
    const command: SleepCommand = {
      _tag: 'LeaveSleep',
      actor: multiplayer.query.player,
      session: String(multiplayer.query.player),
      requestId: `sleep-${String(takeThenIncrement(state.nextSleepRequest))}`,
      expectedRevision: state.networkSleepState.get().revision,
      clientTick: Math.floor(performance.now()),
    }
    state.networkSleepState.set(queueSleepCommand(state.networkSleepState.get(), command))
    Effect.runFork(multiplayer.transport.sendSleep({ _tag: 'SleepCommand', command }))
  }
  if (multiplayer === undefined) state.sleepRuntimeState.set(reconcileSleepers(
    state.sleepRuntimeState.get(),
    connectedSurvivalPlayers,
    (location) => {
      const context = getOrCreateDimensionChunkContext(location.dimension)
      const reading = Effect.runSync(context.chunkStore.getBlock(blockPosition(location.bedPosition.x, location.bedPosition.y, location.bedPosition.z)))
      return reading._tag === 'Block' && typeOfBlock(reading.block) === 'bed'
    },
  ))
  const sleepAdvance = multiplayer === undefined ? advanceSleep(
    state.sleepRuntimeState.get(),
    deltaSecs,
    connectedSurvivalPlayers.size,
    requiredSleepRatio,
    SLEEP_SECS,
  ) : {
    state: state.sleepRuntimeState.get(),
    skipToMorning: state.networkSleepState.get().skippedRevision === state.networkSleepState.get().revision
      && state.appliedNightSkipRevision.get() !== state.networkSleepState.get().revision,
  }
  state.sleepRuntimeState.set(sleepAdvance.state)
  const requiredSleepers = requiredSleeperCount(connectedSurvivalPlayers.size, requiredSleepRatio)
  document.body.setAttribute('data-sleeping-players', String(state.sleepRuntimeState.get().sleepers.length))
  document.body.setAttribute('data-sleep-required', String(requiredSleepers))
  if (sleepAdvance.skipToMorning) {
    state.appliedNightSkipRevision.set(multiplayer === undefined ? null : state.networkSleepState.get().revision)
    if (multiplayer === undefined) {
      const clearWeather: WeatherState = { weather: 'clear', remainingSecs: 300 }
      yield* time.setTimeOfDay(InterpolationFraction(0.25))
      Effect.runSync(weather.applyTransition(clearWeather))
      presentWeather(clearWeather)
      markSessionDirty()
    }
    state.sleepRuntimeState.set(initialSleepRuntimeState())
    document.body.setAttribute('data-sleep-result', 'morning-skipped')
  }
  const sleepers = new Set(state.sleepRuntimeState.get().sleepers.map((sleeper) => sleeper.playerId))
  overlays.sleep.update({
    sleeping: sleepers.has(localSleepPlayerId),
    asleep: sleepers.size,
    required: requiredSleepers,
    awake: [...(multiplayer?.players ?? [])].flatMap(([id, player]) => sleepers.has(String(id)) ? [] : [String(player.name).slice(0, 64)]),
    deltaSecs,
  })
  // The public drain clears every kind. Remove only correlated brewing
  // refusals so the other host consumers retain their own unsupported records.
  const unsupportedBrewing = yield* Ref.modify(gameplayState.unsupportedOperations, (operations) => {
    const matched: Array<{
      readonly requestId: string
      readonly action: 'insert' | 'collect' | 'drink'
      readonly reason: (typeof operations)[number]['reason']
    }> = []
    const retained: Array<(typeof operations)[number]> = []
    for (const operation of operations) {
      const pending = operation.requestId === undefined ? undefined : pendingItemUses.get(operation.requestId)
      if (operation.requestId !== undefined && pending?.kind === 'brewing') {
        matched.push({ requestId: operation.requestId, action: pending.action, reason: operation.reason })
      } else {
        retained.push(operation)
      }
    }
    return [matched, retained]
  })
  for (const operation of unsupportedBrewing) {
    pendingItemUses.delete(operation.requestId)
    state.brewingStatus.set(`Cannot ${operation.action} brewing item: ${operation.reason}`)
    renderBrewingUi()
  }

  const itemUseResults = Effect.runSync(drainItemUseResults(gameplayState))
  for (const result of itemUseResults) {
    if (yield* context.services.pickBlock.settle(result)) continue
    if ('action' in result && result.action === 'UseEmptyMap') {
      if (result.success) {
        markSessionDirty()
        renderPlayerUi()
      } else {
        console.warn('Unable to create map', result.outcome)
      }
      continue
    }
    if ('action' in result && result.action === 'AdvanceFurnace') {
      if (!('plan' in result)) {
        console.warn('Unable to advance furnace', result.failure)
        pendingFurnaceAdvances.delete(result.requestId)
        continue
      }
      const key = pendingFurnaceAdvances.get(result.requestId)
      pendingFurnaceAdvances.delete(result.requestId)
      const furnace = key === undefined ? undefined : furnaceStates.get(key)
      if (key !== undefined && furnace !== undefined) {
        const applied = advanceFurnaceRuntime(furnace.state, result.plan)
        if (applied.deferredSecs > 0) {
          deferredFurnaceAdvanceSecs.set(
            key,
            (deferredFurnaceAdvanceSecs.get(key) ?? 0) + applied.deferredSecs,
          )
        }
        if (applied.changed) {
          furnaceStates.set(key, { ...furnace, state: applied.state })
          markSessionDirty(result.plan.smeltedCount > 0 || result.plan.fuelConsumed > 0 ? undefined : 'continuous')
          if (h5aState.inventoryOpen.get() && inventoryMode() === 'furnace') renderPlayerUi()
        }
      }
      continue
    }
    state.lastObservedItemUse.set(result)
    if (yield* context.services.heldItemUse.settle(result)) continue
    const pending = pendingItemUses.get(result.requestId)
    pendingItemUses.delete(result.requestId)
    if (pending?.kind === 'brewing') {
      if (!('action' in result)) {
        if (result.outcome === 'PlayerDead') {
          state.brewingStatus.set(`Cannot ${pending.action} brewing item: PlayerDead`)
        }
      } else if (pending.action === 'insert' && (
        result.action === 'InsertBrewingFuel' || result.action === 'InsertBrewingBottle'
        || result.action === 'InsertBrewingIngredient'
      )) {
        state.brewingStatus.set(result.success
          ? `Inserted ${pending.item}` : `Cannot insert item: ${result.failure}`)
      } else if (pending.action === 'collect' && result.action === 'CollectBrewingBottle') {
        state.brewingStatus.set(result.outcome._tag === 'Collected'
          ? `Collected ${result.outcome.item}`
          : result.outcome._tag === 'InventoryFull'
            ? 'Inventory is full' : `Cannot collect bottle: ${result.outcome._tag}`)
      } else if (pending.action === 'drink' && result.action === 'DrinkPotion') {
        state.brewingStatus.set(result.success
          ? `Drank ${result.outcome.item}` : `Cannot drink bottle: ${result.failure._tag}`)
      }
      if (result.success) {
        markSessionDirty()
        renderPlayerUi()
      }
      renderBrewingUi()
      continue
    }
    if (pending === undefined || !result.success) continue

    // Successful item-use outcomes already include their committed storage,
    // crop, durability and vitals changes; only presentation remains here.
    if (!('action' in result) && pending.kind === 'ignition' && pending.heldItem === result.heldItem) {
      if (
        result.outcome._tag === 'Portal'
        && result.outcome.outcome._tag === 'Lit'
        && result.outcome.outcome.cells.length === result.outcome.outcome.frame.interior.length
        && result.outcome.outcome.cells.length > 0
      ) {
        const anchor = [...result.outcome.outcome.cells].sort((left, right) =>
          left.y - right.y || left.x - right.x || left.z - right.z
        )[0]
        if (anchor !== undefined) {
          registerPortal({ dimension: pending.dimension, position: anchor })
        }
      } else if (result.outcome._tag === 'Fire' && result.outcome.outcome._tag === 'Lit') {
        const lit = result.outcome.outcome.position
        const reading = yield* currentChunkStore.getBlock(blockPosition(lit.x, lit.y, lit.z))
        state.lastObservedItemUse.set({ ...result, ignitedBlock: reading._tag === 'Block' ? reading.block : null })
      }
    } else if (
      'action' in result
      && result.action === 'EatFood'
      && pending.kind === 'eat'
      && result.outcome._tag === 'consume'
      && multiplayer !== undefined
    ) {
      multiplayerClient.sendVitalsCommand({ _tag: 'eat', item: result.heldItem })
    }
    markSessionDirty()
  }

  // gameplayStages omits brewing-advance; this is its sole local clock owner (I4).
  if (multiplayer === undefined) {
    const queued = new Set((yield* Ref.get(gameplayState.pendingItemUses)).map((request) => request.requestId))
    for (const [requestId, use] of pendingItemUses) {
      if (use.kind === 'brewing' && use.action !== 'drink' && !queued.has(requestId)) pendingItemUses.delete(requestId)
    }
    const pendingBrewing = [...pendingItemUses.values()].some((use) => use.kind === 'brewing' && use.action !== 'drink')
    const drained = yield* Effect.result(brewingStands.drainBroken(targeting.coordinator, yield* Ref.get(gameplayState.tickCount), pendingBrewing))
    if (Result.isFailure(drained)) console.warn('Unable to settle broken brewing stand', drained.failure)
    if (Result.isSuccess(drained) && drained.success) {
      if (!pendingBrewing) setBrewingOpen(false)
      markSessionDirty()
    }
    const before = yield* brewingService.snapshot.pipe(
      Effect.provideService(WorldCommitCoordinator, targeting.coordinator),
    )
    // Empty stands need no commit. An interrupted recipe still needs advance to
    // reset its progress, even when its ingredient or bottles were removed.
    if (before.brewProgressSecs > 0 || (
      before.ingredient !== undefined && before.fuelCharges > 0
      && before.bottles.some((bottle) => bottle !== undefined)
    )) {
      const advanced = yield* brewingService.advance(deltaSecs).pipe(
        Effect.provideService(WorldCommitCoordinator, targeting.coordinator),
      )
      if (advanced.brewed > 0 || advanced.state.fuelCharges !== before.fuelCharges) markSessionDirty()
      else if (advanced.state.brewProgressSecs !== before.brewProgressSecs) markSessionDirty('continuous')
      renderBrewingUi()
    }
  }

  const mobDrops = multiplayer === undefined
    ? Effect.runSync(drainMobDrops(gameplayState))
    : []
  for (const drop of mobDrops) {
    increment(state.nextMobDropId)
    observedMobDrops.push({ ...drop, renderId: `mob-drop-${state.nextMobDropId.get()}` })
  }
  if (multiplayer === undefined) {
    const living = new Set((yield* world.entities.snapshot).entities.map(({ id }) => String(id)))
    const observed = observeMobDeaths(state.mobDeathMemory.get(), {
      drops: mobDrops,
      // Read, not drained: mx-gameplay still has to turn it into orbs.
      queuedExperience: yield* Ref.get(gameplayState.mobExperience),
      orbs: yield* experienceOrbs(targeting.coordinator).pipe(Effect.orDie),
      isAlive: (source) => living.has(source),
    })
    state.mobDeathMemory.set(observed.memory)
    playMobDeaths(adapters.audio, observed.deaths)
    const absorbed = (yield* drainExperienceOrbAbsorptionExecutions(gameplayState))
      .some(({ outcome }) => outcome._tag === 'Completed')
    if (mobDrops.length > 0 || absorbed || playerHeals.length > 0) markSessionDirty()
  }

  if (multiplayer === undefined && dimensionAfterFrame === 'end') {
    yield* gameplayState.enderDragonEncounter.setDragonPosition({ dimension: 'end', ...endDragonPosition() })
  }
  const dragonEvents = multiplayer === undefined
    ? Effect.runSync(gameplayState.enderDragonEncounter.drainEvents)
    : []
  for (const event of dragonEvents) {
    switch (event._tag) {
      case 'PlayerDamaged': {
        if (dimensionAfterFrame !== 'end') break
        const dragon = endDragonPosition()
        const player = Effect.runSync(playerApi.pose).feetPosition
        if (Math.hypot(dragon.x - player.x, dragon.y - player.y, dragon.z - player.z) <= 6) {
          applyPlayerDamage({ amount: event.amount, cause: 'generic' })
          queueEndAudio('playerHit', player)
        }
        break
      }
      case 'ExperienceRewarded': {
        const currentVitals = Effect.runSync(world.vitals.snapshot)
        Effect.runSync(world.vitals.restore(addVitalsExperience(currentVitals, ExperienceDelta(event.amount))))
        queueEndAudio('dragonReward', endDragonWorldPosition())
        break
      }
      case 'DragonEggRewarded':
        if (!state.dragonEggRewarded.get()) {
          Effect.runSync(spawnDroppedItems(entityManager, [{
            item: event.item,
            count: event.count,
            at: endDragonWorldPosition(),
          }]))
          state.dragonEggRewarded.set(true)
        }
        break
      case 'ExitPortalMaterializationRequested':
        if (!state.exitPortalMaterialized.get()) {
          const portalY = 64
          const edits: Array<WorldWriteBatch['edits'][number]> = []
          for (const position of endPortalClearance()) {
            edits.push({ position, block: Option.getOrThrow(blockIdOf('air')) })
          }
          for (let x = -1; x <= 1; x += 1) {
            for (let z = -1; z <= 1; z += 1) {
              edits.push({ position: blockPosition(x, portalY, z), block: END_PORTAL_BLOCK.PORTAL })
            }
          }
          const dimensionContext = getOrCreateDimensionChunkContext(dimensionAfterFrame)
          for (const edit of edits) {
            const chunk = chunkCoordOfBlock(edit.position)
            const key = chunkKeyOf(chunk)
            if (!dimensionContext.streamLoaded.has(key)) {
              yield* dimensionContext.chunkStore.load(chunk)
              dimensionContext.streamLoaded.add(key)
            }
          }
          yield* writeBlocks(asDimensionId(dimensionAfterFrame), edits)
          state.exitPortalMaterialized.set(true)
          queueEndAudio('exitPortal', position(PositionAxis(0), PositionAxis(portalY), PositionAxis(0)))
        }
        break
      case 'DragonDamagedByPlayer':
      case 'DragonDamagedByCrystal':
        queueEndAudio('dragonHurt', endDragonWorldPosition())
        playAudioEvent(adapters.audio, { kind: 'attack' }, { position: endDragonWorldPosition() })
        break
    }
  }
  if (dragonEvents.length > 0) markSessionDirty()
  const dragonSnapshot = endDragonSnapshot()
  canvas.setAttribute('data-end-dragon-phase', dragonSnapshot.phase)
  canvas.setAttribute('data-end-dragon-health', String(dragonSnapshot.health))
  canvas.setAttribute(
    'data-end-crystals-remaining',
    String((yield* standingEndCrystals(targeting.coordinator).pipe(Effect.orDie)).length),
  )
  endAudio.update({
    dimension: dimensionAfterFrame,
    phase: dragonSnapshot.phase === 'dead' ? 'defeated' : 'active',
    nowSecs,
    listener: postFramePose.feetPosition,
    listenerForward: adapters.getReadAudioListenerForward(),
    events: adapters.drainEndAudioEvents(),
  })
})

type FramePresentationFailure = Effect.Error<
  | H5cTickContext['h5a']['playerApi']['pose']
  | H5cTickContext['h5a']['playerApi']['dimension']
  | ReturnType<H5cTickContext['services']['presentWeatherRuntime']>
  | ReturnType<H5cTickContext['services']['syncRenderedEntities']>
>

/**
 * The once-per-render-frame output, run after the frame's ticks. It reads the
 * state the ticks left and writes only display and frame counters.
 * `partialTick` and `simulationTick` are reserved for entity interpolation.
 */
export const runFramePresentation = <DebugOverlayFailure>(
  context: H5cFramePresentationContext<DebugOverlayFailure>,
  frame: H5cFramePresentationInput,
): Effect.Effect<void, FramePresentationFailure | DebugOverlayFailure> => Effect.gen(function* () {
  const { raw, nowSecs } = frame
  const { h5a, h5b, services, state } = context
  const { playerApi, renderCrosshair } = h5a
  const { renderPlayerUi, projectileHud } = h5b
  const {
    weather,
    presentWeatherRuntime,
    syncRenderedEntities,
    renderBrewingUi,
    playerSettings,
    adapters: { audio },
    fpsValue,
    captionView,
  } = services
  const pose = yield* playerApi.pose
  const dimension = yield* playerApi.dimension

  yield* presentWeatherRuntime(yield* weather.snapshot, pose, nowSecs)

  const activeProjectileCount = h5b.state.projectileRuntimeState.get().projectiles
    .filter((projectile) => projectile.dimension === dimension)
    .length
  projectileHud.textContent = `Arrows ${String(activeProjectileCount)}`
  projectileHud.hidden = activeProjectileCount === 0

  yield* syncRenderedEntities()
  if (h5a.state.brewingOpen.get()) renderBrewingUi()
  renderPlayerUi()
  renderCrosshair(nowSecs)
  const captions = playerSettings().captionsEnabled ? audio.visible(KernelMonotonicTimeSecs(nowSecs)) : []
  Result.getOrThrow(captionView.render(captionLines(captions, KernelMonotonicTimeSecs(nowSecs))))

  state.framesTotal.set(state.framesTotal.get() + 1)
  state.fpsCounter.set(advanceFpsCounter(state.fpsCounter.get(), raw))
  fpsValue.textContent = String(Math.round(state.fpsCounter.get().fps))

  // Readable by a test without a QA command: the frame count IS the claim
  // that the loop is running, and docs/e2e-triage.md #4 is exactly that claim.
  document.body.setAttribute('data-frames', String(state.framesTotal.get()))

  yield* runTickDebugOverlayFrame(context.updateDebugOverlay, {
    framesTotal: state.framesTotal.get(),
    raw,
  })
})
