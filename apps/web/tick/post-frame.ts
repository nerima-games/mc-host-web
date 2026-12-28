import { WorldId } from '@nerima-games/mx-multiplayer'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { AngleRadians, BlockId, blockIdOf, blockPositionKeyOf, EnchantmentLevel, EntityHealthPoints, EntityId, isEntityKind, position, PositionAxis, StackCount } from '@nerima-games/mc-kernel'
import { BlockLength, BlocksPerSecond, DeltaTimeSecs, PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '@nerima-games/mc-physics'
import { addExperience as addVitalsExperience, CropSnapshotSchema, durabilityForItem, ExperienceDelta, PlayerStorageSnapshotSchema, targetBlockFromPlayerPose, type ItemStack } from '@nerima-games/mc-sim'
import { DEFAULT_MELEE_REACH, DroppedItemOwnerSnapshotSchema, GAMEPLAY_CROPS_OWNER_ID, GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE, INITIAL_SUFFOCATION_DAMAGE_STATE, INITIAL_VOID_DAMAGE_STATE, drainMeleeAttackResults, enchantmentLevel, entityHitboxDimensionsOf, MeleeFallDistanceSchema, requestMobKnockback, resolveEnvironmentalContactDamage, resolveSuffocationDamage, resolveVoidDamage, shotTarget, SuffocationDamageElapsedSecs, VoidDamageElapsedSecs } from '@nerima-games/mx-gameplay'
import { blockReachFor, ENDER_DRAGON_MELEE_REACH, WITHER_MELEE_REACH } from '../block-reach'
import { targetsInteractiveBlock } from '../block-screen-target'
import { advanceBowFeedback } from '../bow-use'

import { playAudioEvent } from '../audio-runtime'
import { distanceToBounds, endCrystalBounds, endCrystalOnRay, standingEndCrystals } from '../end-crystals'
import { withDroppedItemComponents } from '../dropped-item-metadata'
import { enchantedItemOf, enchantmentsOf, withEnchantments } from '../enchanted-item-state'
import { recoverTravel } from '../entrypoints/host-travel-recovery'
import { initialFootstepRuntimeState } from '../footstep-runtime'
import { furnaceExperience } from '../furnace-runtime'
import { aimedVehicle, cellsAlong, VEHICLE_ITEM } from '../vehicle-attack'
import { isDropInDimension, launchDroppedItem } from '../dropped-item-owner'
import { throwHeldItem, throwSelectedItem, type ThrowSpawnContext } from './basic-controls'
import type { H5bPostFrameContext, H5bPostFrameInput, H5bPostFrameResult } from './h5b-context'
import { blockBrokenEvent, damageDirection, projectileImpactedEvent, projectileLaunchedEvent } from './hit-feedback'
import { miningWearOf } from './mining-tool-wear'

export const runTickPostFrame = (
  context: H5bPostFrameContext,
  input: H5bPostFrameInput,
): Effect.Effect<H5bPostFrameResult, Effect.Error<
  | ReturnType<H5bPostFrameContext['resolveTargetedPrimaryAttack']>
  | ReturnType<H5bPostFrameContext['applyPortalTravels']>
  | ReturnType<H5bPostFrameContext['applyEndPortalTravels']>
  | H5bPostFrameContext['h5a']['world']['inventory']['snapshot']
> | Result.Result.Failure<
  | ReturnType<H5bPostFrameContext['applyWorldExplosion']>
  | ReturnType<H5bPostFrameContext['isGameplayBlockSolid']>
  | ReturnType<H5bPostFrameContext['advanceWitherRuntime']>
  | ReturnType<H5bPostFrameContext['damageRuntimeWither']>
>> => Effect.gen(function* () {
  const { frame, movement, ticksTotal } = input
  const h5a = context.h5a
  const targeting = h5a.targeting
  const h5aState = h5a.state
  const state = context.state
  const {
    multiplayerEntities,
    pickupRetryTicks,
    dimensionContexts,
    pendingBlockBreakConfirmations,
    pendingMiningToolDamage,
    customNames,
    furnaceKeyOf,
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
    renderPlayerUi,
    renderTradeUi,
    enqueueMultiplayerPlayerMove,
    sendEntityCommand,
    sendItemThrow,
    applyPortalTravels,
    applyEndPortalTravels,
    notify,
    applyPlayerDamage,
    alignActiveDimension,
    resetSimState: resetSimStateAction,
    resolveFallDamage,
    isStandingOnCell,
    pressurePlateOccupancy,
    environmentalContactsForPose,
    eyeBlocksForPose,
    isGameplayBlockSolid,
    applyWorldExplosion,
    resetBowUse: resetBowUseAction,
    projectedInventoryEnchantedItem,
    takeHoveredItem,
    takeOverflow,
    durabilityWearWithEnchantments,
    endDragonPosition,
    inventoryMeleeDamage,
    requestIdFor,
    canFireBow,
    bowCharge,
    bowDamage,
    bowDamageWithEnchantments,
    advanceFootstepRuntime,
    audio,
    hitFeedback,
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
    advanceMiningProgress,
    isLegacyGameplayItemType,
    projectEnchantedItem,
    miningLootContextForItem,
    requestMeleeAttack,
    requestBlockBreak,
    requestPotatoHarvest,
    pendingItemUses,
    vehicleList,
    vehicleService,
    spawnDroppedItems,
  } = context
  const {
    world,
    entityManager,
    playerApi,
    simState,
    currentChunkContext: getCurrentChunkContext,
    currentChunkStore,
    blockPosition,
    blockTypeOfId,
    gameplayState,
    multiplayer,
    furnaceStates,
    isCreativeMode,
    survivalHunger,
    playerIsDead,
    setInventoryOpen,
    markSessionDirty,
    syncTouchControls,
    droppedItemMetadata,
    droppedItemMetadataKey,
    isDroppedItemBehaviour,
    canvas,
    resetPrimaryAttackGesture: resetPrimaryAttackGestureAction,
  } = h5a
  const { sendVitalsCommand } = context
  const readInventoryMode = context.inventoryMode
  const EYE_LEVEL_OFFSET = h5a.eyeLevelOffset
  const witherRevision = context.witherRevision()
  const enderDragonRevision = context.enderDragonRevision()
  const activeVillagerId = context.activeVillagerId()

  let blockBreakCounters = state.blockBreakCounters.get()
  let environmentalContactDamageState = state.environmentalContactDamageState.get()
  let voidDamageState = state.voidDamageState.get()
  let suffocationDamageState = state.suffocationDamageState.get()
  let witherRuntimeState = state.witherRuntimeState.get()
  let projectileRuntimeState = state.projectileRuntimeState.get()
  let eyeOfEnderRuntimeState = state.eyeOfEnderRuntimeState.get()
  let bowUseState = state.bowUseState.get()
  let footstepRuntimeState = state.footstepRuntimeState.get()
  let nextWitherCommand = state.nextWitherCommand.get()
  let nextEnderDragonCommand = state.nextEnderDragonCommand.get()
  let nextMeleeAttackRequestId = state.nextMeleeAttackRequestId.get()
  let miningProgress = state.miningProgress.get()
  let primaryAttackGestureConsumed = state.primaryAttackGestureConsumed.get()
  let activeChestId = state.activeChestId.get()
  let activeFurnaceKey = state.activeFurnaceKey.get()
  let tradeStatus = state.tradeStatus.get()
  const tireFromAttacks = (count: number): Effect.Effect<void> => Effect.gen(function* () {
    if (isCreativeMode) return
    if (multiplayer === undefined) yield* Effect.orDie(survivalHunger.submit({ _tag: 'attack', count }))
    else sendVitalsCommand({ _tag: 'activity', activity: 'attack', amount: count })
  })
  const resetPrimaryAttackGesture = (): void => {
    try {
      resetPrimaryAttackGestureAction()
    } finally {
      miningProgress = state.miningProgress.get()
      primaryAttackGestureConsumed = state.primaryAttackGestureConsumed.get()
    }
  }
  const resetBowUse = (): void => {
    try {
      resetBowUseAction()
    } finally {
      bowUseState = state.bowUseState.get()
    }
  }
  const resetSimState = (physicsEnabled: boolean): void => {
    try {
      resetSimStateAction(physicsEnabled)
    } finally {
      environmentalContactDamageState = state.environmentalContactDamageState.get()
      voidDamageState = state.voidDamageState.get()
      suffocationDamageState = state.suffocationDamageState.get()
      bowUseState = state.bowUseState.get()
    }
  }

  // World generation places nether wart without a crop record, and gameplay refuses to harvest a crop it has no record of.
  const isRecordedCrop = (
    dimension: string,
    at: Readonly<{ x: number; y: number; z: number }>,
    blockId: BlockId,
  ) => Effect.map(
    targeting.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema),
    ({ state: { crops } }) => crops.some((entry) => entry.dimension === dimension
      && entry.position.x === at.x && entry.position.y === at.y && entry.position.z === at.z
      && blockId === Option.getOrThrow(blockIdOf(entry.crop))),
  )

  // Effect finalizers also run when targeting fails or the frame is interrupted.
  return yield* Effect.gen(function* () {
    const {
      raw,
      nowSecs,
      deltaSecs,
      dead,
      held,
      attackTriggered,
      attackHeld,
      useTriggered,
      useHeld,
      looked,
    } = frame
    let deadAfterFrame = dead
    // Only the frame of the death can name its cause; hits on the body afterwards must not.
    if (!dead) state.lastDamageDetail.set({})
    const {
      poseBeforeFrame,
      groundedBeforeFrame,
      dimensionBeforeFrame,
      sprinting,
    } = movement

    // Literal block names below belong to the pinned built-in registry.
    // Missing ids are a dependency invariant violation, not an air fallback.
    const playerPosition = Effect.runSync(playerApi.pose).feetPosition
    const playerDimension = Effect.runSync(playerApi.dimension)
    const gameplayTick = yield* Ref.get(gameplayState.tickCount)
    if (multiplayer !== undefined) {
      for (const entity of multiplayerEntities.values()) {
        if (entity._tag !== 'item-drop') continue
        const dx = entity.at.x - playerPosition.x
        const dy = entity.at.y - playerPosition.y
        const dz = entity.at.z - playerPosition.z
        if (dx * dx + dy * dy + dz * dz > 1.5 * 1.5) continue
        if (!isDroppedItemPickupEligible(ticksTotal, pickupRetryTicks.get(entity.entityId))) continue
        sendEntityCommand({ _tag: 'EntityPickupCommand', entityId: entity.entityId })
      }
    } else for (const entity of Effect.runSync(world.entities.entities)) {
      if (deadAfterFrame) break
      if (!isDroppedItemBehaviour(entity.behaviour)) continue
      if (!isDroppedItemPickupEligible(gameplayTick, entity.behaviour.eligibleFromFrame)) continue
      const metadataKey = droppedItemMetadataKey(playerDimension, String(entity.id))
      const metadata = droppedItemMetadata.get(metadataKey)
        ?? droppedItemMetadataFromBehaviour(entity.behaviour)
      const dx = entity.feetPosition.x - playerPosition.x
      const dy = entity.feetPosition.y - playerPosition.y
      const dz = entity.feetPosition.z - playerPosition.z
      if (dx * dx + dy * dy + dz * dz > 1.5 * 1.5) continue

      const storageOwner = yield* targeting.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema).pipe(Effect.orDie)
      const storage = storageOwner.state
      const slots = [...storage.inventory.slots]
      const durability = [...storage.inventoryDurability]
      const destinations: number[] = []
      const behaviour = entity.behaviour
      if (behaviour === undefined) continue
      const maxCount = maxStackCountForItem(behaviour.item)
      let remaining: number = behaviour.count
      const sameDurability = (slot: number): boolean =>
        JSON.stringify(durability[slot] ?? null)
          === JSON.stringify(behaviour.durability ?? null)
      const enchantments = metadata.enchantedItem?.enchantments ?? []
      const metadataMatches = (slot: number): boolean => {
        const key = String(slot)
        return customNames.get(key) === metadata.customName
          && JSON.stringify(enchantmentsOf(slots[slot])) === JSON.stringify(enchantments)
      }

      for (let slot = 0; slot < slots.length && remaining > 0; slot += 1) {
        const current = slots[slot]
        if (current === undefined || current.item !== behaviour.item
          || current.count >= maxCount || !sameDurability(slot) || !metadataMatches(slot)) continue
        const accepted = Math.min(maxCount - current.count, remaining)
        // Both counts are bounded by this item's stack limit.
        slots[slot] = Result.getOrThrow(itemStack(
          current.item,
          current.count + accepted,
          { components: current.components },
        ))
        destinations.push(slot)
        remaining -= accepted
      }
      for (let slot = 0; slot < slots.length && remaining > 0; slot += 1) {
        if (slots[slot] !== undefined) continue
        const accepted = Math.min(maxCount, remaining)
        // Accepted is positive and bounded by this item's stack limit.
        slots[slot] = withEnchantments(Result.getOrThrow(itemStack(
          entity.behaviour.item,
          accepted,
          behaviour.itemComponents === undefined
            ? {}
            : { components: { ...behaviour.itemComponents, customName: undefined, enchantments: undefined } },
        )), enchantments)
        durability[slot] = behaviour.durability ?? null
        destinations.push(slot)
        remaining -= accepted
      }
      if (remaining === entity.behaviour.count) continue

      const dropsOwner = yield* targeting.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema).pipe(Effect.orDie)
      const drop = dropsOwner.state.items.find((item) => item.id === entity.id && isDropInDimension(item, playerDimension))
      if (drop === undefined || drop.behaviour.count !== behaviour.count) continue
      const items = remaining === 0
        ? dropsOwner.state.items.filter((item) => item.id !== entity.id)
        : dropsOwner.state.items.map((item) => item.id === entity.id
          ? { ...item, behaviour: { ...item.behaviour, count: StackCount(remaining) } }
          : item)
      yield* targeting.coordinator.commit({
        expectedRevision: storageOwner.revision,
        expectedDimensions: [],
        changes: [
          { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: { ...storage, inventory: { slots }, inventoryDurability: durability } },
          { ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: { ...dropsOwner.state, items } },
        ],
      }).pipe(Effect.orDie)
      for (const slot of destinations) {
        const key = String(slot)
        if (metadata.customName === undefined) customNames.delete(key)
        else customNames.set(key, metadata.customName)
      }
      if (remaining === 0) {
        droppedItemMetadata.delete(metadataKey)
      }
      playAudioEvent(audio, { kind: 'pickup' })
      markSessionDirty()
      renderPlayerUi()
    }

    const villagerTradeResults = multiplayer === undefined || !h5aState.multiplayerHandshakeComplete.get()
      ? Effect.runSync(drainVillagerTradeResults(gameplayState))
      : []
    for (const result of villagerTradeResults) {
      if (result.villagerId !== activeVillagerId) continue
      tradeStatus = villagerTradeStatus(result)
      state.tradeStatus.set(tradeStatus)
      if (result._tag === 'Traded') markSessionDirty()
    }
    if (villagerTradeResults.length > 0) renderTradeUi()

    if (multiplayer !== undefined) {
      enqueueMultiplayerPlayerMove(nowSecs)
    }

    // The stage commits the destination before its world batch, so a failed
    // batch puts the player back through the owner-backed view.
    if (multiplayer === undefined) yield* recoverTravel(
      Effect.andThen(applyPortalTravels(), applyEndPortalTravels()),
      playerApi.restore(poseBeforeFrame, dimensionBeforeFrame),
      () => notify('travelFailed'),
    )

    if (multiplayer === undefined && activeChestId !== undefined && h5aState.inventoryOpen.get()
      && readInventoryMode() === 'chest' && (yield* world.inventory.containerSnapshot(activeChestId)) === null) {
      activeChestId = undefined
      state.activeChestId.set(activeChestId)
      setInventoryOpen(false)
    }

    const retryingHarvestPositions = new Set(
      (yield* Ref.get(gameplayState.pendingItemUses))
        .filter((request) => 'action' in request && request.action === 'HarvestPotato')
        .map((request) => request.positionKey),
    )
    for (const pending of pendingBlockBreakConfirmations.splice(0)) {
      const context = dimensionContexts.get(pending.dimension)
      if (context === undefined) continue
      const reading = Effect.runSync(context.chunkStore.getBlock(blockPosition(pending.position.x, pending.position.y, pending.position.z)))
      const nextBlockBreakCounters = observeBlockBreakCompletion(
        blockBreakCounters,
        pending.blockId,
        reading._tag === 'Block' ? reading.block : undefined,
      )
      if (nextBlockBreakCounters === blockBreakCounters) {
        // A conflicted harvest stays queued until its atomic commit succeeds.
        if (retryingHarvestPositions.has(blockPositionKeyOf(blockPosition(pending.position.x, pending.position.y, pending.position.z)))) {
          pendingBlockBreakConfirmations.push(pending)
        }
        continue
      }
      blockBreakCounters = nextBlockBreakCounters
      canvas.setAttribute('data-breaks-completed', String(blockBreakCounters.completed))
      hitFeedback.observe(blockBrokenEvent(ticksTotal, pending.dimension, pending.position, pending.blockId))
      playAudioEvent(
        audio,
        { kind: 'mining', blockType: Result.getOrThrow(blockTypeOfId(BlockId(pending.blockId))) },
        {
          position: position(
            PositionAxis(pending.position.x + 0.5),
            PositionAxis(pending.position.y + 0.5),
            PositionAxis(pending.position.z + 0.5),
          ),
        },
      )
      if (pending.blockId !== 104) continue
      const key = furnaceKeyOf(pending)
      const furnace = furnaceStates.get(key)
      if (furnace !== undefined) {
        const at = position(
          PositionAxis(pending.position.x + 0.5),
          PositionAxis(pending.position.y + 0.5),
          PositionAxis(pending.position.z + 0.5),
        )
        const contents = [furnace.state.input, furnace.state.fuel, furnace.state.output]
          .filter((stack): stack is ItemStack => stack !== undefined)
          .map((stack) => ({
            ...withDroppedItemComponents(stack),
            at,
            ...(enchantmentsOf(stack).length === 0 ? {} : { eligibleFromFrame: gameplayTick + 1 }),
          }))
        if (contents.length > 0) {
          const dropped = Effect.runSync(spawnDroppedItems(entityManager, contents))
          dropped.forEach((entity, index) => {
            const stack = contents[index]
            if (stack === undefined) return
            const enchantedItem = enchantedItemOf(stack, durabilityForItem(stack.item))
            if (enchantedItem === undefined) return
            droppedItemMetadata.set(droppedItemMetadataKey(pending.dimension, String(entity.id)), { enchantedItem })
          })
        }
        // The server owns experience in multiplayer.
        const { output } = furnace.state
        if (multiplayer === undefined && output !== undefined) {
          const vitals = yield* world.vitals.snapshot
          yield* world.vitals.restore(addVitalsExperience(
            vitals,
            ExperienceDelta(furnaceExperience(output.item, output.count, Math.random())),
          ))
        }
        furnaceStates.delete(key)
        markSessionDirty()
      }
      if (activeFurnaceKey === key && h5aState.inventoryOpen.get() && readInventoryMode() === 'furnace') {
        activeFurnaceKey = undefined
        state.activeFurnaceKey.set(activeFurnaceKey)
        setInventoryOpen(false)
      }
    }

    for (const pending of pendingMiningToolDamage.splice(0)) {
      const context = dimensionContexts.get(pending.dimension)
      if (context === undefined) continue
      const reading = Effect.runSync(context.chunkStore.getBlock(blockPosition(pending.position.x, pending.position.y, pending.position.z)))
      if (reading._tag !== 'Block' || reading.block === pending.blockId) continue

      const selected = Effect.runSync(world.inventory.snapshot).slots[pending.slotIndex]
      if (selected?.item !== pending.item) continue

      const enchantedItem = projectedInventoryEnchantedItem(pending.slotIndex)
      const appliedWear = enchantedItem === null
        ? pending.wear
        : durabilityWearWithEnchantments(pending.wear, enchantedItem, Array.from({ length: pending.wear }, () => Math.random()))
      if (appliedWear === 0) continue
      const damageResult = Effect.runSync(
        world.inventory.damageAt(
          { _tag: 'Inventory', slotIndex: pending.slotIndex },
          appliedWear,
        ),
      )
      if (damageResult._tag === 'Broken') {
        customNames.delete(String(pending.slotIndex))
      }
      if (damageResult._tag === 'Damaged' || damageResult._tag === 'Broken') {
        markSessionDirty()
      }
    }

    // After the pending mining wear, so a tool is worn before it leaves the inventory.
    if (frame.dropRequest !== undefined && multiplayer !== undefined) {
      sendItemThrow(h5aState.selectedHotbarIndex.get(), frame.dropRequest)
    }
    const localDropRequest = multiplayer === undefined ? frame.dropRequest : undefined
    const overflow = takeOverflow()
    if (localDropRequest !== undefined || frame.hoveredDropRequest !== undefined || overflow.length > 0) {
      const dimension = yield* playerApi.dimension
      const spawnContext: ThrowSpawnContext = {
        pose: yield* playerApi.pose,
        dimension,
        currentTick: gameplayTick,
        droppedItemMetadata,
        droppedItemMetadataKey,
        spawnDroppedItem: (drop, velocity) =>
          launchDroppedItem(h5a.targeting.coordinator, { ...drop, dimension }, velocity).pipe(Effect.orDie),
      }
      const hovered = frame.hoveredDropRequest === undefined ? undefined : yield* takeHoveredItem(frame.hoveredDropRequest)
      const held = hovered === undefined ? overflow : [...overflow, hovered]
      for (const item of held) yield* throwHeldItem(spawnContext, item)
      const thrown = localDropRequest !== undefined && (yield* throwSelectedItem({
        ...spawnContext,
        slotIndex: h5aState.selectedHotbarIndex.get(),
        storage: yield* world.inventory.storageSnapshot,
        restoreStorage: (storage) => world.inventory.restoreStorage(storage).pipe(Effect.orDie),
        customNames,
      }, localDropRequest))
      if (thrown || held.length > 0) {
        markSessionDirty()
        renderPlayerUi()
      }
    }

    const playerDamages = Effect.runSync(drainPlayerDamages(gameplayState))
    // Gameplay applies contact and explosion damage to vitals; status effects still
    // go through the host's own armour rules.
    for (const event of playerDamages) {
      if ((event._tag === 'HostileContact' || event._tag === 'Explosion') && event.damage.amount > 0) {
        hitFeedback.playerHurt(damageDirection(yield* playerApi.pose, event.at), event.at)
      }
      if (event._tag === 'HostileContact' && event.damage.amount > 0 && multiplayer === undefined && !dead) {
        state.lastDamageDetail.set({ deathMob: event.kind })
      }
      switch (event._tag) {
        case 'StatusEffect':
          applyPlayerDamage(event.damage, EntityHealthPoints(event.minimumHealthPoints))
          break
        case 'FireContact':
        case 'HostileContact':
        case 'Explosion':
          applyPlayerDamage(event.damage, undefined, 'applied')
          break
      }
    }
    const playerHeals = Effect.runSync(drainPlayerHeals(gameplayState))
    if (multiplayer === undefined && playerDamages.length > 0) {
      markSessionDirty()
      if (playerIsDead()) {
        setInventoryOpen(false)
        if (document.pointerLockElement === canvas) document.exitPointerLock()
      }
    }
    deadAfterFrame = playerIsDead()

    // A portal may change dimension in the same frame that gameplay confirms an
    // attack. Drain the results before dimension reset clears the outboxes. Gameplay wears the
    // weapon per swing; the host keeps only when the last swing landed, for the crosshair pulse.
    const meleeResults = yield* drainMeleeAttackResults(gameplayState)
    const meleeHits = meleeResults.filter((result) => result.success).length
    if (meleeHits > 0) {
      yield* tireFromAttacks(meleeHits)
      state.lastMeleeHitAtSecs.set(nowSecs)
      playAudioEvent(audio, { kind: 'attack' })
    }

    // mx-gameplay removes a broken tool from the inventory without reporting it, so metadata
    // left on a now-empty inventory slot would pass to the next item stored there. Only
    // slot keys (decimal indices) are pruned: equipment and container keys are cleared by
    // their own paths, and multiplayer replaces the names from server messages.
    if (multiplayer === undefined) {
      const { slots } = yield* world.inventory.snapshot
      for (const key of [...customNames.keys()]) {
        if (!/^\d+$/u.test(key) || slots[Number(key)] !== undefined) continue
        customNames.delete(key)
        markSessionDirty()
      }
    }

    let postFramePose = Effect.runSync(playerApi.pose)
    let dimensionAfterFrame = Effect.runSync(playerApi.dimension)
    if (
      dead &&
      (dimensionAfterFrame !== dimensionBeforeFrame ||
        postFramePose.feetPosition.x !== poseBeforeFrame.feetPosition.x ||
        postFramePose.feetPosition.y !== poseBeforeFrame.feetPosition.y ||
        postFramePose.feetPosition.z !== poseBeforeFrame.feetPosition.z)
    ) {
      Effect.runSync(playerApi.restore(poseBeforeFrame, dimensionBeforeFrame))
      postFramePose = poseBeforeFrame
      dimensionAfterFrame = dimensionBeforeFrame
    }

    const dimensionChanged =
      dimensionAfterFrame !== dimensionBeforeFrame ||
      dimensionAfterFrame !== getCurrentChunkContext().dimension
    if (dimensionChanged) {
      resetPrimaryAttackGesture()
      resetBowUse()
      alignActiveDimension(dimensionAfterFrame)
      resetSimState(!deadAfterFrame)
      markSessionDirty()
    }

    const landingImpact = Effect.runSync(Ref.get(simState.landingImpact))
    if (!deadAfterFrame && !dimensionChanged && Option.isSome(landingImpact)) {
      // Landing impacts contain validated finite fall distances.
      const fallDamage = Result.getOrThrow(resolveFallDamage(landingImpact.value.fallDistance))
      if (fallDamage !== undefined) {
        const previousDamageDetail = state.lastDamageDetail.get()
        if (multiplayer === undefined) state.lastDamageDetail.set({ deathFallBlocks: landingImpact.value.fallDistance })
        else if (!isCreativeMode) hitFeedback.playerFell(fallDamage.amount)
        const appliedDamage = applyPlayerDamage(fallDamage)
        if (multiplayer === undefined && appliedDamage !== undefined && appliedDamage > 0) hitFeedback.playerFell(Math.round(appliedDamage * 10) / 10)
        else if (multiplayer === undefined) state.lastDamageDetail.set(previousDamageDetail)
        markSessionDirty()
        if (playerIsDead()) {
          setInventoryOpen(false)
          if (document.pointerLockElement === canvas) document.exitPointerLock()
        }
      }
    }
    deadAfterFrame = playerIsDead()

    // Plate occupancy is entity/AABB work this host owns (mx-redstone does
    // not — see pressurePlateOccupancy's declaration), so it is computed
    // from the resolved post-movement pose, same as environmental contact
    // just below. Only an occupancy CHANGE dirties the redstone snapshot;
    // syncRedstoneSnapshot itself does not run every frame, so re-detecting
    // "still standing here" every tick would set redstoneDirty forever.
    if (!deadAfterFrame && !dimensionChanged && multiplayer === undefined) {
      for (const [key, plate] of pressurePlateOccupancy) {
        if (plate.dimension !== dimensionAfterFrame) continue
        const occupied = isStandingOnCell(
          postFramePose.feetPosition,
          plate.position.x,
          plate.position.y,
          plate.position.z,
        )
        if (occupied !== plate.occupied) {
          pressurePlateOccupancy.set(key, { ...plate, occupied })
          h5aState.redstoneDirty.set(true)
        }
      }
    }

    // Landing damage resolves before block contact in the same frame.
    if (!deadAfterFrame && !dimensionChanged && multiplayer === undefined) {
      // Contacts and elapsed time come from the validated host simulation state.
      const environmentalDamage = Result.getOrThrow(resolveEnvironmentalContactDamage(
        environmentalContactDamageState,
        environmentalContactsForPose(postFramePose),
        h5aState.simulationElapsedSecs.get(),
      ))
      environmentalContactDamageState = environmentalDamage.state
      const gameMode = isCreativeMode ? 'creative' : 'survival'
      const voidDamage = Result.getOrThrow(resolveVoidDamage(
        voidDamageState,
        { feetY: PositionAxis(postFramePose.feetPosition.y), gameMode },
        VoidDamageElapsedSecs(h5aState.simulationElapsedSecs.get()),
      ))
      voidDamageState = voidDamage.state
      const suffocationDamage = Result.getOrThrow(resolveSuffocationDamage(
        suffocationDamageState,
        { eyeBlocks: eyeBlocksForPose(postFramePose), gameMode },
        SuffocationDamageElapsedSecs(h5aState.simulationElapsedSecs.get()),
      ))
      suffocationDamageState = suffocationDamage.state
      const damages = [...environmentalDamage.damages, ...voidDamage.damages, ...suffocationDamage.damages]
      for (const damage of damages) applyPlayerDamage(damage)
      if (damages.length > 0) {
        markSessionDirty()
        if (playerIsDead()) {
          setInventoryOpen(false)
          if (document.pointerLockElement === canvas) document.exitPointerLock()
        }
      }
    } else if (deadAfterFrame) {
      environmentalContactDamageState = INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE
      voidDamageState = INITIAL_VOID_DAMAGE_STATE
      suffocationDamageState = INITIAL_SUFFOCATION_DAMAGE_STATE
    }
    deadAfterFrame = playerIsDead()
    syncTouchControls()

    // mc-server's advanceWitherRuntime and mc-sim's ProjectileWorld.blockBounds
    // take synchronous boolean answers, so a failed solidity read cannot leave
    // their callbacks as a typed failure. The callback keeps the first failure
    // and answers solid, as mx-gameplay answers for an unloaded chunk; the frame
    // then fails with the kept failure before the advance result is committed,
    // so that answer never reaches runtime state.
    const recordingSolidity = () => {
      let failure: Option.Option<Result.Result.Failure<ReturnType<typeof isGameplayBlockSolid>>> = Option.none()
      return {
        isSolid: (cell: Readonly<{ x: number; y: number; z: number }>): boolean => {
          const reading = isGameplayBlockSolid(cell)
          if (Result.isSuccess(reading)) return reading.success
          if (Option.isNone(failure)) failure = Option.some(reading.failure)
          return true
        },
        failure: () => failure,
      }
    }

    if (!deadAfterFrame && !dimensionChanged) {
      const witherSolidity = recordingSolidity()
      const advancedWitherResult = advanceWitherRuntime(
        witherRuntimeState,
        dimensionAfterFrame,
        postFramePose.feetPosition,
        Math.min(deltaSecs, 0.1),
        (_skull, position) => witherSolidity.isSolid({
          x: Math.floor(position.x),
          y: Math.floor(position.y),
          z: Math.floor(position.z),
        }),
      )
      const witherSolidityFailure = witherSolidity.failure()
      if (Option.isSome(witherSolidityFailure)) yield* Effect.fail(witherSolidityFailure.value)
      const advancedWither = yield* Effect.fromResult(advancedWitherResult)
      witherRuntimeState = advancedWither.state
      if (advancedWither.meleeDamage > 0) {
        applyPlayerDamage({ amount: advancedWither.meleeDamage, cause: 'generic' })
      }
      for (const explosion of advancedWither.explosions) {
        const result = applyWorldExplosion(
          explosion.position,
          explosion.power,
          Math.floor(h5aState.simulationElapsedSecs.get() * 20),
          explosion.destroysResistantBlocks,
        )
        if (Result.isFailure(result)) console.warn('Unable to apply wither explosion', result.failure)
        yield* Effect.fromResult(result)
      }
      if (advancedWither.explosions.length > 0 || advancedWither.meleeDamage > 0) markSessionDirty()
    }

    if (deadAfterFrame) {
      projectileRuntimeState = initialProjectileRuntimeState()
      eyeOfEnderRuntimeState = initialEyeOfEnderRuntimeState()
    } else if (!dimensionChanged && multiplayer === undefined) {
      const projectileEntities = Effect.runSync(world.entities.entities)
      const projectileSolidity = recordingSolidity()
      const crystals = dimensionAfterFrame === 'end'
        ? yield* standingEndCrystals(targeting.coordinator).pipe(Effect.orDie)
        : []
      const projectileWorld = {
        blockBounds: (
          start: Readonly<{ x: number; y: number; z: number }>,
          end: Readonly<{ x: number; y: number; z: number }>,
        ) => {
          const bounds = []
          for (let x = Math.floor(Math.min(start.x, end.x)); x <= Math.floor(Math.max(start.x, end.x)); x += 1) {
            for (let y = Math.floor(Math.min(start.y, end.y)); y <= Math.floor(Math.max(start.y, end.y)); y += 1) {
              for (let z = Math.floor(Math.min(start.z, end.z)); z <= Math.floor(Math.max(start.z, end.z)); z += 1) {
                if (projectileSolidity.isSolid({ x, y, z })) {
                  bounds.push({ minX: PositionAxis(x), minY: PositionAxis(y), minZ: PositionAxis(z), maxX: PositionAxis(x + 1), maxY: PositionAxis(y + 1), maxZ: PositionAxis(z + 1) })
                }
              }
            }
          }
          return bounds
        },
        entities: [
          ...projectileEntities
            .filter(({ kind }) => kind !== 'dropped_item')
            .map((entity) => {
              const { width, height } = entityHitboxDimensionsOf(entity.kind, entity.behaviour)
              return {
                id: entity.id,
                bounds: {
                  minX: PositionAxis(entity.feetPosition.x - width / 2),
                  minY: PositionAxis(entity.feetPosition.y),
                  minZ: PositionAxis(entity.feetPosition.z - width / 2),
                  maxX: PositionAxis(entity.feetPosition.x + width / 2),
                  maxY: PositionAxis(entity.feetPosition.y + height),
                  maxZ: PositionAxis(entity.feetPosition.z + width / 2),
                },
              }
            }),
          ...witherRuntimeState.withers
            .filter((wither) => wither.dimension === dimensionAfterFrame)
            .map((wither) => ({
              id: EntityId(wither.id),
              bounds: {
                minX: PositionAxis(wither.state.feetPosition.x - 0.75),
                minY: PositionAxis(wither.state.feetPosition.y),
                minZ: PositionAxis(wither.state.feetPosition.z - 0.75),
                maxX: PositionAxis(wither.state.feetPosition.x + 0.75),
                maxY: PositionAxis(wither.state.feetPosition.y + 3.5),
                maxZ: PositionAxis(wither.state.feetPosition.z + 0.75),
              },
            })),
          ...crystals.map((crystal) => ({ id: crystal.id, bounds: endCrystalBounds(crystal) })),
          {
            id: EntityId('player'),
            bounds: {
              minX: PositionAxis(postFramePose.feetPosition.x - PLAYER_HALF_WIDTH),
              minY: PositionAxis(postFramePose.feetPosition.y),
              minZ: PositionAxis(postFramePose.feetPosition.z - PLAYER_HALF_WIDTH),
              maxX: PositionAxis(postFramePose.feetPosition.x + PLAYER_HALF_WIDTH),
              maxY: PositionAxis(postFramePose.feetPosition.y + PLAYER_HALF_HEIGHT * 2),
              maxZ: PositionAxis(postFramePose.feetPosition.z + PLAYER_HALF_WIDTH),
            },
          },
        ],
        isInWater: (position: Readonly<{ x: number; y: number; z: number }>) => {
          const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(
            Math.floor(position.x),
            Math.floor(position.y),
            Math.floor(position.z),
          )))
          return reading._tag === 'Block' && Result.getOrThrow(blockTypeOfId(reading.block)) === 'water'
        },
        bounds: {
          minX: PositionAxis(-30_000_000),
          minY: PositionAxis(-64),
          minZ: PositionAxis(-30_000_000),
          maxX: PositionAxis(30_000_000),
          maxY: PositionAxis(320),
          maxZ: PositionAxis(30_000_000),
        },
      }
      const advancedProjectiles = advanceProjectileRuntime(
        projectileRuntimeState,
        projectileWorld,
        dimensionAfterFrame,
        DeltaTimeSecs(Math.min(deltaSecs, 0.1)),
      )
      const projectileSolidityFailure = projectileSolidity.failure()
      if (Option.isSome(projectileSolidityFailure)) yield* Effect.fail(projectileSolidityFailure.value)
      projectileRuntimeState = advancedProjectiles.state
      for (const impact of advancedProjectiles.impacts) {
        if (impact.hit.kind === 'entity' && impact.hit.entityId === 'player') {
          if (impact.shooterId === 'player' || isCreativeMode) continue
          const { feetPosition, yawRadians } = postFramePose
          const source = {
            x: feetPosition.x - impact.velocity.x,
            z: feetPosition.z - impact.velocity.z,
          }
          hitFeedback.playerHurt(damageDirection({ feetPosition, yawRadians }, source), source)
          applyPlayerDamage({ amount: impact.damage, cause: 'projectile' })
          markSessionDirty()
          continue
        }
        hitFeedback.observe(projectileImpactedEvent(ticksTotal, dimensionAfterFrame, impact))
        if (impact.hit.kind !== 'entity') continue
        const entityId = impact.hit.entityId
        const hitWither = witherRuntimeState.withers.find(({ id }) => id === entityId)
        if (hitWither !== undefined) {
          const result = yield* Effect.fromResult(damageRuntimeWither(witherRuntimeState, hitWither.id, impact.damage, 'ranged'))
          witherRuntimeState = result.state
          if (result.death !== undefined) {
            Effect.runSync(spawnDroppedItems(entityManager, [{
              item: result.death.drop.item,
              count: result.death.drop.count,
              at: result.death.drop.position,
            }]))
          }
          markSessionDirty()
          continue
        }
        if (crystals.some(({ id }) => id === entityId)) {
          const destroyed = yield* gameplayState.enderDragonEncounter.destroyEndCrystal(entityId)
          if (destroyed._tag === 'Applied') markSessionDirty()
          continue
        }
        const target = projectileEntities.find(({ id }) => String(id) === entityId)
        if (target === undefined) continue
        Effect.runSync(resolveBowHits(entityManager, [{ id: target.id, damage: impact.damage }]))
        const horizontalSpeed = Math.hypot(impact.velocity.x, impact.velocity.z)
        if (horizontalSpeed > 0 && impact.knockback > 0) {
          yield* requestMobKnockback(gameplayState, {
            id: target.id,
            direction: { _tag: 'Away', x: impact.velocity.x / horizontalSpeed, z: impact.velocity.z / horizontalSpeed },
            distance: BlockLength(impact.knockback),
          })
        }
        markSessionDirty()
      }
      const recovery = recoverProjectile(
        projectileRuntimeState,
        dimensionAfterFrame,
        postFramePose.feetPosition,
        1.5,
      )
      if (recovery.recovered !== null) {
        const leftover = Effect.runSync(world.inventory.add('arrow', 1))
        if (leftover === 0) {
          projectileRuntimeState = recovery.state
          markSessionDirty()
        }
      }
    }
    if (!deadAfterFrame && !dimensionChanged) {
      const advancedEyes = advanceEyeOfEnderRuntime(
        eyeOfEnderRuntimeState,
        dimensionAfterFrame,
        Math.min(deltaSecs, 0.1),
      )
      eyeOfEnderRuntimeState = advancedEyes.state
      for (const settlement of advancedEyes.settlements) {
        if (!settlement.breaks && multiplayer === undefined) {
          Effect.runSync(spawnDroppedItems(entityManager, [{
            item: 'eye_of_ender',
            count: 1,
            at: position(PositionAxis(settlement.position.x), PositionAxis(settlement.position.y), PositionAxis(settlement.position.z)),
          }]))
        }
        markSessionDirty()
      }
    }
    const bowInventory = Effect.runSync(world.inventory.snapshot)
    const selectedBowItem = bowInventory.slots[h5aState.selectedHotbarIndex.get()]?.item ?? null
    // `raw`, NOT `deltaSecs` — bow charge is how long a player held a button,
    // a wall-clock fact, not a physics integration step. `deltaSecs` clamps
    // to MAX_FRAME_SECS to keep a backgrounded tab from taking one giant
    // physics step, which is correct for physics but would make sustained
    // slow frames undercount real hold duration and silently drop the shot.
    // Do not fold this back into `deltaSecs` to "simplify" it.
    // Aimed at a workstation, the press opens it and the bow does not draw.
    const useOpensBlock = useTriggered && selectedBowItem === 'bow'
      && (yield* Effect.orDie(targetsInteractiveBlock(currentChunkStore, h5a.targeting, postFramePose, blockReachFor(isCreativeMode))))
    const bowAdvance = advanceBowUse({
      state: bowUseState,
      useTriggered: useTriggered && !useOpensBlock,
      useHeld,
      cancelled: deadAfterFrame || dimensionChanged || h5aState.inventoryOpen.get(),
      selectedItem: selectedBowItem,
      selectedSlotIndex: h5aState.selectedHotbarIndex.get(),
      arrowCount: bowInventory.slots.reduce(
        (count, slot) => count + (slot?.item === 'arrow' ? slot.count : 0),
        0,
      ),
      elapsedSecs: raw,
    })
    const previousBowUseState = bowUseState
    bowUseState = bowAdvance.state
    state.bowFeedbackActive.set(advanceBowFeedback(
      state.bowFeedbackActive.get(), useHeld,
      selectedBowItem === 'bow' && !deadAfterFrame && !dimensionChanged && !h5aState.inventoryOpen.get(),
      bowAdvance.capturedUse,
    ))
    if (multiplayer !== undefined) {
      if (previousBowUseState._tag === 'Idle' && (bowUseState._tag === 'Drawing' || bowAdvance.release !== null)) {
        sendEntityCommand({ _tag: 'BowUseCommand', action: 'start' })
      }
      if (bowAdvance.release !== null) sendEntityCommand({ _tag: 'BowUseCommand', action: 'release' })
    }
    if (
      multiplayer === undefined &&
      bowAdvance.release !== null &&
      canFireBow(bowAdvance.release.chargeSecs) &&
      bowInventory.slots[bowAdvance.release.bowSlotIndex]?.item === 'bow'
    ) {
      const enchantedBow = projectedInventoryEnchantedItem(bowAdvance.release.bowSlotIndex)
      const appliedWear = enchantedBow === null
        ? 1
        : durabilityWearWithEnchantments(1, enchantedBow, [Math.random()])
      const settlement = appliedWear === 0
        ? (() => {
            const arrowSlotIndex = bowInventory.slots.findIndex((slot) => slot?.item === 'arrow')
            if (arrowSlotIndex < 0) return { _tag: 'MissingConsumable' } as const
            const result = Effect.runSync(world.inventory.removeAt(arrowSlotIndex, 'arrow', 1))
            return result._tag === 'Removed'
              ? { _tag: 'Applied' } as const
              : { _tag: 'MissingConsumable' } as const
          })()
        : Effect.runSync(world.inventory.consumeAndDamageAt({
            consume: { item: 'arrow', count: 1 },
            damage: {
              location: { _tag: 'Inventory', slotIndex: bowAdvance.release.bowSlotIndex },
              expectedItem: 'bow',
              amount: appliedWear,
            },
          }))
      if (settlement._tag === 'Applied') {
        const damage = 'damage' in settlement ? settlement.damage : undefined
        if (
          damage !== undefined &&
          typeof damage === 'object' &&
          damage !== null &&
          '_tag' in damage &&
          damage._tag === 'Broken'
        ) {
          customNames.delete(String(bowAdvance.release.bowSlotIndex))
        }
        const charge = bowCharge(bowAdvance.release.chargeSecs)
        const baseDamage = bowDamage(charge)
        projectileRuntimeState = launchRuntimeProjectile(projectileRuntimeState, {
          dimension: dimensionAfterFrame,
          position: position(
            postFramePose.feetPosition.x,
            PositionAxis(postFramePose.feetPosition.y + EYE_LEVEL_OFFSET),
            postFramePose.feetPosition.z,
          ),
          yawRadians: AngleRadians(postFramePose.yawRadians),
          pitchRadians: AngleRadians(-postFramePose.pitchRadians),
          speed: BlocksPerSecond(8 + 24 * charge),
          damage: enchantedBow === null
            ? baseDamage
            : bowDamageWithEnchantments(baseDamage, enchantedBow),
          knockback: 0.35 + 0.65 * charge,
          shooterId: EntityId('player'),
        })
        const launched = projectileRuntimeState.projectiles.at(-1)
        if (launched !== undefined) hitFeedback.observe(projectileLaunchedEvent(ticksTotal, launched, postFramePose.yawRadians))
        markSessionDirty()
      }
    }

    const groundedAfterFrame = Effect.runSync(Ref.get(simState.isGrounded))
    const moved =
      dimensionChanged ||
      postFramePose.feetPosition.x !== poseBeforeFrame.feetPosition.x ||
      postFramePose.feetPosition.y !== poseBeforeFrame.feetPosition.y ||
      postFramePose.feetPosition.z !== poseBeforeFrame.feetPosition.z
    if (!deadAfterFrame && !dimensionChanged) {
      const horizontalDistance = Math.hypot(
        postFramePose.feetPosition.x - poseBeforeFrame.feetPosition.x,
        postFramePose.feetPosition.z - poseBeforeFrame.feetPosition.z,
      )
      const footstepBlock = Effect.runSync(currentChunkStore.getBlock(blockPosition(
        Math.floor(postFramePose.feetPosition.x),
        Math.floor(postFramePose.feetPosition.y - 0.1),
        Math.floor(postFramePose.feetPosition.z),
      )))
      footstepRuntimeState = advanceFootstepRuntime(footstepRuntimeState, {
        grounded: groundedAfterFrame && !h5aState.swimmingState.get().active,
        horizontalDistance,
        standingOnBlockId: footstepBlock._tag === 'Block'
          ? footstepBlock.block
          : Option.getOrThrow(blockIdOf('air')),
        sneaking: held('sneak') > 0,
        dead: deadAfterFrame,
        dimensionChanged,
        position: postFramePose.feetPosition,
      }, audio)
      if (!isCreativeMode && horizontalDistance > 0) {
        const swimming = h5aState.swimmingState.get().active
        if (multiplayer === undefined) {
          if (swimming) yield* Effect.orDie(survivalHunger.submit({ _tag: 'swim', distance: horizontalDistance }))
          else if (!sprinting) yield* Effect.orDie(survivalHunger.submit({ _tag: 'walk', distance: horizontalDistance }))
          else if (groundedAfterFrame) yield* Effect.orDie(survivalHunger.submit({ _tag: 'sprint', distance: horizontalDistance }))
        }
        // mx-multiplayer's PlayerVitalsCommand has no 'sprint' activity
        // literal (protocol.d.ts: Schema.Literal<['walk','swim','jump',
        // 'attack','mine']>), so the network path folds sprinting into
        // 'walk' — a narrower exhaustion cost than single-player until the
        // protocol grows the tag.
        else sendVitalsCommand({ _tag: 'activity', activity: swimming ? 'swim' : 'walk', amount: horizontalDistance })
      }
      if (
        !isCreativeMode && groundedBeforeFrame &&
        !groundedAfterFrame && held('jump') > 0
      ) {
        if (multiplayer === undefined) Effect.runSync(survivalHunger.submit({ _tag: 'jump', count: 1, sprinting }))
          else sendVitalsCommand({ _tag: 'activity', activity: 'jump', amount: 1 })
      }
    } else {
      footstepRuntimeState = initialFootstepRuntimeState()
    }
    if (dimensionChanged) markSessionDirty()
    else if (looked || moved) markSessionDirty('continuous')
    Effect.runSync(Ref.set(gameplayState.targetPosition, postFramePose.feetPosition))

    if (attackTriggered && !primaryAttackGestureConsumed) {
      const eye = { ...postFramePose.feetPosition, y: postFramePose.feetPosition.y + EYE_LEVEL_OFFSET }
      const horizontal = Math.cos(postFramePose.pitchRadians)
      const forward = {
        x: -Math.sin(postFramePose.yawRadians) * horizontal,
        y: Math.sin(postFramePose.pitchRadians),
        z: -Math.cos(postFramePose.yawRadians) * horizontal,
      }
      const target = witherRuntimeState.withers
        .filter((wither) => wither.dimension === dimensionAfterFrame)
        .map((wither) => {
          const center = { ...wither.state.feetPosition, y: wither.state.feetPosition.y + 1.75 }
          const dx = center.x - eye.x
          const dy = center.y - eye.y
          const dz = center.z - eye.z
          const distance = Math.hypot(dx, dy, dz)
          const alignment = distance === 0 ? 1 : (dx * forward.x + dy * forward.y + dz * forward.z) / distance
          return { wither, distance, alignment }
        })
        .filter(({ distance, alignment }) => distance <= WITHER_MELEE_REACH && alignment >= 0.8)
        .sort((left, right) => left.distance - right.distance)[0]
      let crystalBeforeWither = false
      if (target !== undefined && dimensionAfterFrame === 'end') {
        const crystal = endCrystalOnRay(
          yield* standingEndCrystals(targeting.coordinator).pipe(Effect.orDie), eye, forward, blockReachFor(isCreativeMode),
        )
        if (crystal !== undefined) {
          const at = target.wither.state.feetPosition
          const witherDistance = distanceToBounds(eye, forward, {
            minX: PositionAxis(at.x - 0.75), minY: PositionAxis(at.y), minZ: PositionAxis(at.z - 0.75),
            maxX: PositionAxis(at.x + 0.75), maxY: PositionAxis(at.y + 3.5), maxZ: PositionAxis(at.z + 0.75),
          })
          const sightSolidity = recordingSolidity()
          const wall = yield* Effect.fromResult(targetBlockFromPlayerPose(postFramePose, blockReachFor(isCreativeMode),
            (x, y, z) => sightSolidity.isSolid({ x, y, z })))
          const sightFailure = sightSolidity.failure()
          if (Option.isSome(sightFailure)) yield* Effect.fail(sightFailure.value)
          crystalBeforeWither = (Option.isNone(wall) || wall.value.distance >= crystal.distance)
            && (witherDistance === undefined || crystal.distance < witherDistance)
        }
      }
      if (target !== undefined && !crystalBeforeWither) {
        if (multiplayer === undefined) {
          const result = yield* Effect.fromResult(damageRuntimeWither(
            witherRuntimeState,
            target.wither.id,
            Math.max(1, inventoryMeleeDamage(h5aState.selectedHotbarIndex.get())),
            'melee',
          ))
          witherRuntimeState = result.state
          // A charging wither ignores damage; only a hit that lands is audible.
          const survivor = result.state.withers.find((wither) => wither.id === target.wither.id)
          if (result.death !== undefined || (survivor !== undefined && survivor.state.healthPoints < target.wither.state.healthPoints)) {
            playAudioEvent(audio, { kind: 'attack' }, { position: target.wither.state.feetPosition })
            yield* tireFromAttacks(1)
          }
          if (result.death !== undefined) {
            Effect.runSync(spawnDroppedItems(entityManager, [{
              item: result.death.drop.item,
              count: result.death.drop.count,
              at: result.death.drop.position,
            }]))
          }
          markSessionDirty()
        } else {
          nextWitherCommand += 1
          Effect.runFork(multiplayer.transport.sendWither({
            _tag: 'DamageWither',
            actor: String(multiplayer.query.player),
            requestId: requestIdFor('wither', nextWitherCommand),
            expectedRevision: witherRevision,
            id: target.wither.id,
            amount: Math.max(1, inventoryMeleeDamage(h5aState.selectedHotbarIndex.get())),
            kind: 'melee',
          }))
          yield* tireFromAttacks(1)
        }
        primaryAttackGestureConsumed = true
      }
    }

    let nearestOtherAttackDistance = Number.POSITIVE_INFINITY
    let crystalInSight = false
    if (attackTriggered && dimensionAfterFrame === 'end' && !primaryAttackGestureConsumed) {
      const horizontal = Math.cos(postFramePose.pitchRadians)
      const aimed = endCrystalOnRay(
        yield* standingEndCrystals(targeting.coordinator).pipe(Effect.orDie),
        { ...postFramePose.feetPosition, y: postFramePose.feetPosition.y + EYE_LEVEL_OFFSET },
        {
          x: -Math.sin(postFramePose.yawRadians) * horizontal,
          y: Math.sin(postFramePose.pitchRadians),
          z: -Math.cos(postFramePose.yawRadians) * horizontal,
        },
        blockReachFor(isCreativeMode),
      )
      if (aimed !== undefined) {
        const selectedSlotIndex = h5aState.selectedHotbarIndex.get()
        const resolution = yield* resolveTargetedPrimaryAttack(currentChunkStore, targeting, {
          meleeDamage: inventoryMeleeDamage(selectedSlotIndex),
          blockReach: blockReachFor(isCreativeMode),
        })
        const vehicle = multiplayer === undefined
          ? aimedVehicle(vehicleList().filter((candidate) => candidate.dimension === dimensionAfterFrame
              && String(candidate.id) !== h5a.mountedVehicleId()), {
              origin: { ...postFramePose.feetPosition, y: postFramePose.feetPosition.y + EYE_LEVEL_OFFSET },
              direction: {
                x: -Math.sin(postFramePose.yawRadians) * horizontal,
                y: Math.sin(postFramePose.pitchRadians),
                z: -Math.cos(postFramePose.yawRadians) * horizontal,
              },
              reach: DEFAULT_MELEE_REACH,
            })
          : undefined
        const sightSolidity = recordingSolidity()
        const wall = yield* Effect.fromResult(targetBlockFromPlayerPose(
          postFramePose,
          blockReachFor(isCreativeMode),
          (x, y, z) => sightSolidity.isSolid({ x, y, z }),
        ))
        const sightFailure = sightSolidity.failure()
        if (Option.isSome(sightFailure)) yield* Effect.fail(sightFailure.value)
        crystalInSight = Option.isNone(wall) || wall.value.distance >= aimed.distance
        if (crystalInSight) {
          nearestOtherAttackDistance = Math.min(
            resolution._tag === 'Melee' ? resolution.target.distance : Number.POSITIVE_INFINITY,
            vehicle?.distance ?? Number.POSITIVE_INFINITY,
          )
        }
        const dragonPosition = endDragonPosition()
        const dx = dragonPosition.x - postFramePose.feetPosition.x
        const dy = dragonPosition.y - (postFramePose.feetPosition.y + EYE_LEVEL_OFFSET)
        const dz = dragonPosition.z - postFramePose.feetPosition.z
        const dragonDistance = Math.hypot(dx, dy, dz)
        const alignment = dragonDistance === 0 ? 1 : (dx * -Math.sin(postFramePose.yawRadians) * horizontal
          + dy * Math.sin(postFramePose.pitchRadians) + dz * -Math.cos(postFramePose.yawRadians) * horizontal) / dragonDistance
        const dragonBeforeCrystal = dragonDistance <= ENDER_DRAGON_MELEE_REACH && alignment >= 0.8 && dragonDistance < aimed.distance
        if (crystalInSight
          && (resolution._tag !== 'Melee' || resolution.target.distance >= aimed.distance)
          && (vehicle === undefined || vehicle.distance >= aimed.distance)
          && !dragonBeforeCrystal) {
          const destroyed = yield* gameplayState.enderDragonEncounter.destroyEndCrystal(aimed.crystal.id)
          if (destroyed._tag === 'Applied') {
            yield* tireFromAttacks(1)
            primaryAttackGestureConsumed = true
            markSessionDirty()
          }
        }
      }
    }

    if (
      attackTriggered
      && dimensionAfterFrame === 'end'
      && !primaryAttackGestureConsumed
    ) {
      const dragonPosition = endDragonPosition()
      const dx = dragonPosition.x - postFramePose.feetPosition.x
      const dy = dragonPosition.y - (postFramePose.feetPosition.y + EYE_LEVEL_OFFSET)
      const dz = dragonPosition.z - postFramePose.feetPosition.z
      const distance = Math.hypot(dx, dy, dz)
      const horizontal = Math.cos(postFramePose.pitchRadians)
      const forward = {
        x: -Math.sin(postFramePose.yawRadians) * horizontal,
        y: Math.sin(postFramePose.pitchRadians),
        z: -Math.cos(postFramePose.yawRadians) * horizontal,
      }
      const alignment = distance === 0 ? 1 : (dx * forward.x + dy * forward.y + dz * forward.z) / distance
      if (distance <= ENDER_DRAGON_MELEE_REACH && distance <= nearestOtherAttackDistance && alignment >= 0.8) {
        const damage = inventoryMeleeDamage(h5aState.selectedHotbarIndex.get())
        if (multiplayer === undefined) {
          const outcome = Effect.runSync(gameplayState.enderDragonEncounter.damageByPlayer(Math.max(1, damage)))
          if (outcome._tag !== 'Rejected') yield* tireFromAttacks(1)
        } else {
          nextEnderDragonCommand += 1
          Effect.runFork(multiplayer.transport.sendEnderDragon({
            _tag: 'DamageEnderDragon',
            actor: String(multiplayer.query.player),
            requestId: `ender-dragon:${nextEnderDragonCommand}`,
            expectedRevision: enderDragonRevision,
          }))
          yield* tireFromAttacks(1)
        }
        primaryAttackGestureConsumed = true
        if (multiplayer === undefined) markSessionDirty()
      }
    }

    // Resolve click rays from the authoritative post-simulation pose. Requests
    // enter gameplay's inbox and are consumed by the next frame.
    if (!deadAfterFrame && !dimensionChanged && (attackHeld || (multiplayer !== undefined && attackTriggered))) {
      if (primaryAttackGestureConsumed) {
        miningProgress = null
      } else {
        const inventoryStorage = Effect.runSync(world.inventory.storageSnapshot)
        const inventorySnapshot = inventoryStorage.inventory
        const selectedSlotIndex = h5aState.selectedHotbarIndex.get()
        const selectedItem = inventorySnapshot.slots[selectedSlotIndex]?.item ?? null
        const enchantedMiningItem = projectEnchantedItem(
          inventorySnapshot.slots[selectedSlotIndex],
          inventoryStorage.inventoryDurability[selectedSlotIndex],
        )
        const resolution = yield* resolveTargetedPrimaryAttack(
            currentChunkStore,
            targeting,
            {
              meleeDamage: inventoryMeleeDamage(selectedSlotIndex),
              blockReach: blockReachFor(isCreativeMode),
            },
          )
        const horizontal = Math.cos(postFramePose.pitchRadians)
        const sight = {
          origin: {
            x: postFramePose.feetPosition.x,
            y: postFramePose.feetPosition.y + EYE_LEVEL_OFFSET,
            z: postFramePose.feetPosition.z,
          },
          direction: {
            x: -Math.sin(postFramePose.yawRadians) * horizontal,
            y: Math.sin(postFramePose.pitchRadians),
            z: -Math.cos(postFramePose.yawRadians) * horizontal,
          },
          reach: DEFAULT_MELEE_REACH,
        }
        const origin = position(PositionAxis(sight.origin.x), PositionAxis(sight.origin.y), PositionAxis(sight.origin.z))
        const candidates = (entries: ReadonlyArray<{ readonly at: { readonly x: number; readonly y: number; readonly z: number }; readonly kind: string }>) =>
          entries.flatMap(({ at, kind }, index) => isEntityKind(kind) && Number.isFinite(at.x) && Number.isFinite(at.y) && Number.isFinite(at.z)
            ? [{ id: EntityId(String(index)), kind, feetPosition: position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)) }]
            : [])
        const players = [...(multiplayer?.players.entries() ?? [])].filter(([, player]) => player.world === dimensionAfterFrame && (player.health === undefined || player.health > 0))
        const living = multiplayer === undefined ? [] : [...multiplayerEntities.values()].filter((entity) => entity._tag === 'living')
        const aimedPlayer = shotTarget(candidates(players.map(([, player]) => ({ at: player.at, kind: 'player' }))), origin, sight.direction.x, sight.direction.y, sight.direction.z, sight.reach)
        const aimedMob = shotTarget(candidates(living.map((entity) => ({ at: entity.at, kind: entity.entityType }))), origin, sight.direction.x, sight.direction.y, sight.direction.z, sight.reach)
        const networkTarget = aimedMob !== undefined && (aimedPlayer === undefined || aimedMob.distance <= aimedPlayer.distance)
          ? { kind: 'mob' as const, hit: aimedMob }
          : aimedPlayer === undefined ? undefined : { kind: 'player' as const, hit: aimedPlayer }
        let networkVisible = networkTarget !== undefined && (resolution._tag !== 'Melee' || networkTarget.hit.distance < resolution.target.distance)
        for (const cell of networkVisible && networkTarget !== undefined ? cellsAlong(sight, networkTarget.hit.distance) : []) {
          if (yield* Effect.fromResult(isGameplayBlockSolid(cell))) networkVisible = false
        }
        const aimed = multiplayer === undefined && (resolution._tag !== 'Melee' || crystalInSight)
          ? aimedVehicle(vehicleList().filter((candidate) => candidate.dimension === dimensionAfterFrame
              && String(candidate.id) !== h5a.mountedVehicleId()), sight)
          : undefined
        let vehicle = aimed !== undefined && (resolution._tag !== 'Melee' || aimed.distance < resolution.target.distance)
          ? aimed.vehicle
          : undefined
        for (const cell of aimed === undefined ? [] : cellsAlong(sight, aimed.distance)) {
          if (yield* Effect.fromResult(isGameplayBlockSolid(cell))) vehicle = undefined
        }
        if (networkVisible && networkTarget !== undefined) {
          miningProgress = null
          if (attackTriggered) {
            if (networkTarget.kind === 'player') {
              const player = players[Number(networkTarget.hit.id)]
              if (player !== undefined) {
                yield* tireFromAttacks(1)
                sendEntityCommand({ _tag: 'PlayerAttackCommand', target: player[0], heldSlot: selectedSlotIndex })
              }
            } else {
              const entity = living[Number(networkTarget.hit.id)]
              if (entity !== undefined) {
                yield* tireFromAttacks(1)
                sendEntityCommand({ _tag: 'EntityAttackCommand', entityId: entity.entityId, heldSlot: selectedSlotIndex })
              }
            }
            primaryAttackGestureConsumed = true
          }
        } else if (!attackHeld) {
          miningProgress = null
        } else if (vehicle !== undefined) {
          miningProgress = null
          if (attackTriggered) {
            yield* vehicleService.despawn(vehicle.id)
            if (!isCreativeMode) {
              yield* Effect.orDie(spawnDroppedItems(entityManager, [{ item: VEHICLE_ITEM[vehicle.type], count: 1, at: vehicle.position }]))
            }
            primaryAttackGestureConsumed = true
            markSessionDirty()
          }
        } else if (resolution._tag === 'Melee') {
          miningProgress = null
          if (attackTriggered) {
            nextMeleeAttackRequestId += 1
            const requestId = `melee-attack-${String(nextMeleeAttackRequestId)}`
            yield* requestMeleeAttack(gameplayState, {
              ...resolution.request,
              requestId,
              motion: {
                onGround: groundedAfterFrame,
                fallDistance: Schema.decodeUnknownSync(MeleeFallDistanceSchema)(
                  yield* Ref.get(simState.accumulatedFallDistance),
                ),
                // mc-sim zeroes the fall distance on a ladder, so a climber never qualifies anyway.
                onClimbable: false,
                inWater: h5aState.swimmingState.get().active,
                sprinting,
                passenger: h5a.mountedVehicleId() !== undefined,
              },
              // mx-gameplay derives damage and enchantments from this slot and wears the
              // weapon in the same commit as the hit, so the host must not wear it again.
              toolLocation: { _tag: 'Inventory', slotIndex: selectedSlotIndex },
            })
            primaryAttackGestureConsumed = true
            markSessionDirty()
          }
        } else {
          const miningItem = selectedItem !== null && isLegacyGameplayItemType(selectedItem)
            ? selectedItem
            : null
          let target: Parameters<typeof advanceMiningProgress>[0]['target'] = null
          if (resolution._tag === 'Block') {
            const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(resolution.target.position.x, resolution.target.position.y, resolution.target.position.z)))
            if (reading._tag === 'Block') {
              const position = blockPosition(
                Math.floor(resolution.target.position.x),
                Math.floor(resolution.target.position.y),
                Math.floor(resolution.target.position.z),
              )
              target = { position, blockId: reading.block }
            }
          }
          const advancement = advanceMiningProgress({
            current: miningProgress,
            target,
            isMining: true,
            selectedItem: miningItem,
            efficiencyLevel: enchantedMiningItem === null
              ? EnchantmentLevel(0)
              : enchantmentLevel(enchantedMiningItem, 'efficiency'),
            deltaSecs,
          })
          miningProgress = isCreativeMode ? null : advancement.nextProgress
          const shouldBreak = isCreativeMode ? attackTriggered : advancement.shouldBreak
          if (shouldBreak && target !== null) {
            if (!isCreativeMode) {
              if (multiplayer === undefined) Effect.runSync(survivalHunger.submit({ _tag: 'mine', blocks: 1 }))
              else sendVitalsCommand({ _tag: 'activity', activity: 'mine', amount: 1 })
            }
            const dimension = Effect.runSync(playerApi.dimension)
            if (multiplayer !== undefined) {
              Effect.runSync(multiplayer.host.enqueueOutbound({
                _tag: 'BlockBreak',
                player: multiplayer.query.player,
                world: WorldId.make(dimension),
                at: target.position,
              }))
            } else if (yield* isRecordedCrop(dimension, target.position, target.blockId)) {
              h5aState.nextItemUseRequestId.set(h5aState.nextItemUseRequestId.get() + 1)
              const requestId = `item-use-${String(h5aState.nextItemUseRequestId.get())}`
              Effect.runSync(
                requestPotatoHarvest(gameplayState, requestId, target.position, Math.random()),
              )
              pendingBlockBreakConfirmations.push({
                dimension,
                position: target.position,
                blockId: target.blockId,
              })
              pendingItemUses.set(requestId, {
                kind: 'harvest',
                dimension,
                position: target.position,
              })
            } else {
              Effect.runSync(
                requestBlockBreak(
                  gameplayState,
                  target.position,
                  {
                    ...miningLootContextForItem(miningItem),
                    silkTouch: enchantedMiningItem !== null
                      && enchantmentLevel(enchantedMiningItem, 'silk_touch') > EnchantmentLevel(0),
                    fortuneLevel: enchantedMiningItem === null
                      ? EnchantmentLevel(0)
                      : enchantmentLevel(enchantedMiningItem, 'fortune'),
                  },
                ),
              )
              pendingBlockBreakConfirmations.push({
                dimension,
                position: target.position,
                blockId: target.blockId,
              })
              const wear = isCreativeMode || selectedItem === null ? 0 : miningWearOf(selectedItem, target.blockId)
              if (selectedItem !== null && wear > 0) {
                pendingMiningToolDamage.push({
                  dimension,
                  position: target.position,
                  blockId: target.blockId,
                  slotIndex: h5aState.selectedHotbarIndex.get(),
                  item: selectedItem,
                  wear,
                })
              }
            }
            blockBreakCounters = recordBlockBreakRequest(blockBreakCounters)
            canvas.setAttribute('data-breaks-requested', String(blockBreakCounters.requested))
            primaryAttackGestureConsumed = true
            if (multiplayer === undefined) {
              h5aState.redstoneDirty.set(true)
              markSessionDirty()
            }
          }
        }
      }
    } else if (deadAfterFrame || dimensionChanged) {
      resetPrimaryAttackGesture()
    }

    return {
      deadAfterFrame,
      dimensionChanged,
      postFramePose,
      dimensionAfterFrame,
      bowAdvance,
      groundedAfterFrame,
      playerHeals,
    } satisfies H5bPostFrameResult
  }).pipe(Effect.ensuring(Effect.sync(() => {
    state.blockBreakCounters.set(blockBreakCounters)
    state.environmentalContactDamageState.set(environmentalContactDamageState)
    state.voidDamageState.set(voidDamageState)
    state.suffocationDamageState.set(suffocationDamageState)
    state.witherRuntimeState.set(witherRuntimeState)
    state.projectileRuntimeState.set(projectileRuntimeState)
    state.eyeOfEnderRuntimeState.set(eyeOfEnderRuntimeState)
    state.bowUseState.set(bowUseState)
    state.footstepRuntimeState.set(footstepRuntimeState)
    state.nextWitherCommand.set(nextWitherCommand)
    state.nextEnderDragonCommand.set(nextEnderDragonCommand)
    state.nextMeleeAttackRequestId.set(nextMeleeAttackRequestId)
    state.miningProgress.set(miningProgress)
    state.primaryAttackGestureConsumed.set(primaryAttackGestureConsumed)
    state.activeChestId.set(activeChestId)
    state.activeFurnaceKey.set(activeFurnaceKey)
    state.tradeStatus.set(tradeStatus)
  })))
})
