/**
 * The browser entry point. THE HOST.
 *
 * Current composition host boundary.
 *
 * ---------------------------------------------------------------------------
 * What this file is, under the prime directive
 * ---------------------------------------------------------------------------
 *
 * `index.ts` says the only code added to the published compose core is Layer
 * composition and the stage order table. This file is neither — it is the
 * HOST, the thing `docs/porting.md` §2 names and `domain/composition.ts` keeps
 * referring to as "the host has the type to discharge it". It is an application
 * entry point, so its runtime dependencies are checked as app code rather than
 * being part of the published core.
 *
 * So the rule this file lives under is not "no game rules" (it has none) but
 * "nothing here may be a rule some module should have owned". Concretely it
 * does five things:
 *
 *   1. builds the platform adapters (clock, browser input),
 *   2. registers each module, discharging what registration requires,
 *   3. calls `composeGame`,
 *   4. mounts the screens mx-ui hands back,
 *   5. drives `runFrameWith` from `requestAnimationFrame`.
 *
 * ---------------------------------------------------------------------------
 * COMPOSED MODULES AND THE REMAINING NETWORK BOUNDARY
 * ---------------------------------------------------------------------------
 *
 * `mc-render`, `mx-ui`, `mx-redstone`, `mx-gameplay` and `mx-multiplayer` are
 * composed. Gameplay supplies its public production services, including the
 * generated chunk store shared with the renderer. The host constructs the
 * browser WebSocket transport and supplies it to the multiplayer module.
 *
 * ---------------------------------------------------------------------------
 * THERE IS A RENDERER NOW, AND THIS FILE STILL DOES NOT DRAW
 * ---------------------------------------------------------------------------
 *
 * This paragraph used to say "mc-render draws nothing yet", and
 * `docs/e2e-triage.md` #1 (`WebGL2 canvas is present and active`) was `fixme`
 * because of it. mc-render now has `application/world-renderer.ts`, and the
 * WebGL2 context on `#game-canvas` is created BY IT — `new WebGLRenderer({
 * canvas })`, inside mc-render, from mc-render's own transcribed parameters.
 *
 * What this file adds is item (1) of the five above and nothing else: `three`
 * is a PLATFORM LIBRARY, supplied here exactly as `window`, `document` and the
 * canvas already are. mc-render describes the seven constructors it needs as
 * structural types in `application/three-surface.ts` and imports `three`
 * nowhere; the host is the only place that can hold the real namespace, because
 * the host is the only place that knows it is in a browser.
 *
 * The line that would have been the violation is still not written. There is no
 * `canvas.getContext(...)` here, no scene, no geometry and no draw call — this
 * file cannot draw a triangle, and `domain/composition.ts` is why. Passing a
 * library to a module that decides what to do with it is wiring; deciding what
 * to draw is a rule, and rules belong to modules.
 *
 * ---------------------------------------------------------------------------
 * THERE IS A WORLD NOW. THIS PARAGRAPH USED TO SAY THE PICTURE WAS A BLUE FIELD
 * ---------------------------------------------------------------------------
 *
 * It read: "No chunk geometry reaches the renderer because no world reaches
 * this page", and it argued that mc-worldgen and mc-meshing COULD NOT be
 * resolved here, for the reason under "WHY THREE MODULES AND NOT SIX".
 *
 * HALF OF THAT WAS RIGHT AND THE HALF THAT WAS WRONG IS THE INTERESTING ONE.
 * The wall was real at the initial package pins: registering `gameplayModule`
 * needed a `ChunkStore`, an `EntityManager` and an `InventoryService`, while
 * the only implementations visible to this host were test doubles. That is
 * historical context now. The current public `mx-gameplay` API supplies the
 * production services used below. DRAWING TERRAIN NEVER NEEDED
 * `gameplayModule`; it needed chunk geometry, and geometry is data.
 *
 * The blocker was stated as a CATEGORY ("registering a module needs services")
 * over a set that included a case which registers nothing — the fourth time
 * this project has recorded that shape (§0.1 of the residual-work document
 * counts the others).
 *
 * WHAT IS ON THE SCREEN: a deterministic generated world, streamed around the
 * player through mx-gameplay's public world constructor. Gameplay collision,
 * block edits and mc-render meshing all observe the same mc-worldgen store;
 * dirty chunk notifications are the only render synchronization path.
 */
import { Cause, Context, Effect, Exit, Layer, Option, Result, Schema, Scope } from 'effect'
import {
  BlockAxis,
  blockPosition,
  blockTypeOfId,
  DimensionIdSchema,
  WorldIdSchema,
  type MonotonicTimeSecs,
  type Position as Vec3,
} from '@nerima-games/mc-kernel'
import {
} from '@nerima-games/mc-physics'
import {
  containerIdAt,
  emptyPlayerStorage,
  itemStack,
  makeBrewingService,
  DomainEventBus,
  DomainEventBusLayer,
  EventSubscriberCapacitySchema,
  makeSimFrameState,
  makeTimeService,
  makeWeatherService,
  maxStackCountForItem,
  WorldCommitCoordinator,
} from '@nerima-games/mc-sim'
import {
  InputService,
  wrapHotbarSelection,
} from '@nerima-games/mc-render'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { makeHostRedstoneContainerRuntime } from './redstone-container-runtime'
import {
  activeDimensionChunkSync,
  drainChunkRenderFaults,
  makeChunkStreaming,
  type DimensionChunkContext,
} from './chunk-streaming'
import {
  advancePlayerSwimmingRuntime,
  initialPlayerSwimmingRuntimeState,
} from './player-swimming-runtime'
import {
  createSaveIndicator,
  IDLE_SAVE_STATUS,
  makeUiFrameState,
  saveStatusMessage,
  type SaveStatus,
  type ChestStorageSlotTarget,
  type FurnaceSlotId,
  type InventoryInteractionTarget,
  type InventoryDragTarget,
} from '@nerima-games/mx-ui'
import {
  advanceFishing,
  advanceMiningProgress,
  bowCharge,
  bowDamage,
  bowDamageWithEnchantments,
  canFireBow,
  cancelFishing,
  durabilityWearWithEnchantments,
  drainPlayerDamages,
  drainPlayerHeals,
  drainVillagerTradeResults,
  EYE_LEVEL_OFFSET,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
  GameplayVillagerTradeSnapshotSchema,
  getPlayerMovementSpeedMultiplier,
  INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE,
  makeGameplayFrameStateForOwner,
  makeGeneratedWorld,
  isDroppedItemBehaviour,
  requestBlockBreak,
  requestFurnaceAdvance,
  requestMeleeAttack,
  requestPotatoHarvest,
  resolveBowHits,
  resolveFallDamage,
  resolveTargetedPrimaryAttack,
  restoreStatusEffects,
  spawnDroppedItems,
  snapshotStatusEffects,
  miningLootContextForItem,
  type IgnitionItemType,
  type HoeItemType,
  type ItemUseResult,
  type MobBehaviour,
  type MobDropEvent,
  type MiningProgressState,
  type FishingSession,
} from '@nerima-games/mx-gameplay'
import {
  WorldId,
  type AuthoritativeEntityState,
} from '@nerima-games/mx-multiplayer'
import { bootTitle, createHostLoading, requireCanvas, requireElement, initializeHostSessionControls, startHostSessionDisplay } from './entrypoints/host-boot'
import { isGameplayHoeItem, isGameplayIgnitionItem, isGameplayUseItemType, isLegacyGameplayItemType, isPlaceableGameplayItem, type GameplayItemType } from './entrypoints/host-items'
import { clampDelta, FIRST_FRAME_SECS, JUMP_SPEED_M_PER_S, PLAYER_STEP_HEIGHT_M, SPRINT_SPEED_M_PER_S, WALK_SPEED_M_PER_S } from './entrypoints/host-tuning'
import { createHostScreenViews, renderHostHud, restoreHostVitalsAtExperience } from './entrypoints/host-hud'
import { leaveHostMultiplayer } from './entrypoints/host-multiplayer'
import { createHostQaBridge, createHostQaTeardown } from './entrypoints/host-qa'
import { clearHostPauseInput, setHostPaused } from './entrypoints/host-pause'
import { createHostSaveIndicator, reportHostPersistenceFailure, requestHostSave } from './entrypoints/host-save-indicator'
import { installHostOnboarding, renderHostOnboarding } from './entrypoints/host-onboarding'
import { createHostRespawn } from './entrypoints/host-respawn'
import { clearHostHeldInput, createHostMouseDown, createHostTouchControls, installHostTouchLook, resetHostPrimaryAttack } from './entrypoints/host-input'
import { alignHostDimension, createDimensionChunkContextResolver, incrementHostChunkCount, isHostChunkLoaded } from './entrypoints/host-dimension'
import { advanceHostSavedGeneration, snapshotHostFishing, snapshotHostResidents, snapshotHostSession } from './entrypoints/host-save-snapshot'
import { addHostCreativeStartingItems, createActiveChunkStore, createHostBlockWriter, readHostBlockAt, restoreHostRespawnLocation } from './entrypoints/host-world'
import { startHostPreview } from './entrypoints/host-preview'
import { reportHostComposition, runHostSessionFrame, runHostStages } from './entrypoints/host-frame'
import { createHostVehicles } from './entrypoints/host-vehicles'
import { createHostPhysics, resetHostSimState } from './entrypoints/host-physics'
import { createHostEnvironmentalContacts } from './entrypoints/host-environmental-contacts'
import { closeHostAudio, installHostAudioListener, setUpHostMusic } from './entrypoints/host-audio'
import {
  configureHostWorldCanvas,
  createHostDebugOverlay,
  createHostWeatherPresentation,
  installHostScreenshots,
  makeDimensionChunkContext,
  makeScreenshotDrawPort,
} from './entrypoints/host-render'
import {
  createFurnaceStates,
  createHostVillagerResidents,
  createHostWorkstations,
  furnaceKeyOf,
  hostActiveFurnaceState,
  removeHostInventoryAt,
  restoreWorkstationMetadata,
  villagerTradeStatus,
  updateHostFurnaceState,
} from './entrypoints/host-workstations'
import { asBlockPosition, createHostRedstoneState, leverKeyOf } from './entrypoints/host-redstone'
import { createHostEndPortalFrames, createHostGameEvents, createPortalStates, endDragonPositionOf, endPortalFrameKey, isHostBowInteractionLocked, portalKeyOf, queueHostPlayerDamage, resetHostBowUse, resolveHostExplosionEffects, selectHostDragonSnapshot, type QueuedPlayerDamage } from './entrypoints/host-game-events'
import {
  advanceBowUse,
  IDLE_BOW_USE,
  type BowUseState,
} from './bow-use'
import { isDroppedItemPickupEligible } from './dropped-item-pickup'
import { droppedItemMetadataFromBehaviour } from './dropped-item-metadata'
import { createItemMetadataStore } from './item-metadata-store'
import {
  projectEnchantedItem,
} from './enchanted-item-state'
import {
  advanceProjectileRuntime,
  initialProjectileRuntimeState,
  launchRuntimeProjectile,
  projectileRenderDescriptors,
  recoverProjectile,
} from './projectile-runtime'
import {
  advanceEyeOfEnderRuntime,
  eyeOfEnderRenderDescriptors,
  initialEyeOfEnderRuntimeState,
} from './eye-of-ender-runtime'
import {
  advanceWitherRuntime,
  damageRuntimeWither,
  initialSleepClientState,
  restoreWitherRuntime,
  type SleepClientState,
  snapshotWitherRuntime,
  witherRenderDescriptors,
} from '@nerima-games/mc-server/shared'
import {
  collectStages,
  composeGame,
  STANDARD_STAGE_SKELETON,
} from '@nerima-games/mc-compose'
import { browserClock } from './clock'
import {
  connectMultiplayer,
  createMultiplayerClient,
  type MultiplayerClientContext,
} from './multiplayer-client'
import {
  EMPTY_BLOCK_BREAK_COUNTERS,
  observeBlockBreakCompletion,
  recordBlockBreakRequest,
  type BlockBreakCounters,
} from './mining-completion'
import {
  consumeNativeInput,
  EMPTY_NATIVE_INPUT_QUEUE,
  type NativeInputQueueState,
} from './native-input-queue'
import { selectedHotbarAfterInput } from './player-experience'
import { createDroppedItemLifetimeTracker } from './dropped-item-lifetime'
import { createSessionSaveCoordinator, snapshotOwnedSessionState } from './session-save-coordinator'
import {
  advanceFootstepRuntime,
  initialFootstepRuntimeState,
} from './footstep-runtime'
import {
  initialSleepRuntimeState,
  type BedRespawnLocation,
} from './sleep-runtime'
import { initialPlayerSettingsWrites } from './settings'
import {
  drainSettingsWrites,
  installHostSettings,
  reportPlayerSettingsLoadFailure,
} from './entrypoints/host-settings'
import { browserGamepadSource, makeHostGamepadInput } from './gamepad-input'
import {
  consumeTouchLook,
  TOUCH_LOOK_CONTROLLER_IDLE,
} from './touch-input'
import {
  makeSessionChunkSource,
  saveSession,
  type SessionPosition,
  type SessionState,
} from './session-persistence'
import {
  gameplayOwnerInitialState,
  restoreInitialWorld,
  restoreLoadedSessionServices,
} from './session-restoration'
import { initializeSessionWorld } from './session-world'
import { makeOwnerBackedHost, type OwnerBackedOwnerIds } from './owner-backed-services'
import { makeFrameBoundary } from './frame-boundary-queue'
import {
  readSessionRoute,
  type SessionRoute,
} from './session-navigation'
import {
  RequestedSessionNotFoundError,
  makePlatformAdapters,
} from './platform-adapters'
import {
  makeHostServiceContext,
  registerHostModules,
  splitStages,
  type GameplayCommitServices,
} from './host-modules'
import { makeHostWorldWrite } from './world-write-port'
import { makeHostGameplayBlockStateWorld } from './gameplay-block-state-world'
import {
  handleLocalPlayerDeath as handleLocalPlayerDeathUi,
  installPlayerPauseMenu,
  renderCrosshair as renderCrosshairUi,
} from './player-ui-h4a'
import { createPlayerUiRuntime } from './player-ui-runtime'
import {
  createPlayerFramePreparation,
  createPlayerSessionRuntime,
  installPlayerLifecycle,
  installPlayerQaSurface,
} from './player-session-runtime'
import { FIXED_TICK_SECS, makeFixedStepFrameLoop } from './tick/fixed-step-frame'
import { mutableState, type H5aTickContext } from './tick/h5a-context'
import type { H5bPostFrameContext } from './tick/h5b-context'
import type { H5cTickContext } from './tick/h5c-context'

const LOOK_SENSITIVITY = 0.0022
const WORLD_SEED = 20260728
const AUTOSAVE_INTERVAL_MS = 5_000
const SAVE_DEBOUNCE_MS = 500
const CRAFTING_STALE_RETRY_LIMIT = 4

const { reportLoading, failBoot, startLoading, renderLoading } = createHostLoading()

type InventoryMode = 'player' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'

const INVENTORY_PRESENTATIONS = {
  player: { label: 'Inventory', width: 2, height: 2 },
  craftingTable: { label: 'Crafting Table', width: 3, height: 3 },
  furnace: { label: 'Furnace', width: 0, height: 0 },
  chest: { label: 'Chest', width: 0, height: 0 },
  anvil: { label: 'Anvil', width: 0, height: 0 },
  enchanting: { label: 'Enchanting Table', width: 0, height: 0 },
} as const

const bootGame = async (
  route: SessionRoute,
): Promise<void> => {
  const gameplayScope = Effect.runSync(Scope.make())
  let bootOwnsGameplayScope = true
  try {
  const { sessionId } = route
  const gameShell = requireElement('game-shell')
  const pauseRoot = requireElement('pause-root')
  const sessionOnboarding = requireElement('session-onboarding')
  const settingsRoot = requireElement('settings-root')
  startHostSessionDisplay(gameShell, sessionId, { startLoading, reportLoading, failBoot, renderLoading })
  const canvas = requireCanvas('game-canvas')
  const screenshots = installHostScreenshots(canvas)
  const hudParent = requireElement('hud-root')
  const saveIndicator = createSaveIndicator(document, requireElement('save-indicator-root'))
  let saveIndicatorStatus: SaveStatus = IDLE_SAVE_STATUS
  const enterSaveState = createHostSaveIndicator(saveIndicator, (status) => { saveIndicatorStatus = status })
  const captionsParent = requireElement('sound-captions')
  const inventoryParent = requireElement('inventory-root')
  const tradeParent = requireElement('trade-root')
  const brewingParent = requireElement('brewing-root')
  const touchControlsParent = requireElement('touch-controls')
  const touchLookSurface = requireElement('touch-look-surface')
  const fpsValue = requireElement('fps-value')
  const { multiplayerStatus, multiplayerChat, multiplayerChatLog, multiplayerChatForm, multiplayerChatInput } = initializeHostSessionControls(fpsValue)
  const stageList = requireElement('stage-order')
  let inventoryOpen = false
  let tradeOpen = false
  let brewingOpen = false
  let brewingStatus = ''
  let activeVillagerId: string | undefined
  let tradeStatus = ''
  let inventoryMode: InventoryMode = 'player'
  let enchantmentSeed = WORLD_SEED
  const {
    customNames,
    enchantedItems,
    droppedItemMetadata,
    droppedItemMetadataKey,
    equipmentMetadataKey,
    containerMetadataKey,
    containerMetadataLocation,
    sameItemMetadata,
    copyItemMetadata,
    deleteItemMetadata,
    deleteContainerMetadata,
    moveItemMetadata,
  } = createItemMetadataStore()
  const droppedItemLifetime = createDroppedItemLifetimeTracker()
  let respawnLocation: BedRespawnLocation | null = null
  let sleepRuntimeState = initialSleepRuntimeState()
  let anvilName = ''
  let anvilStatus = ''
  let enchantingStatus = ''
  let paused = false

  const { touchControls, touchAvailable } = createHostTouchControls(gameShell)
  let touchLookState = TOUCH_LOOK_CONTROLLER_IDLE

  installHostTouchLook(touchLookSurface, () => touchLookState, (state) => { touchLookState = state })

  // -------------------------------------------------------------------------
  // 1. Platform adapters
  // -------------------------------------------------------------------------
  //
  // Storage, audio, input, redstone, and renderer are constructed in
  // `./platform-adapters` and returned as one typed struct. The two closures
  // keep the adapters' pointer-lock / modal predicates reading this host's
  // live UI state instead of a stale copy of it.
  const adapters = await makePlatformAdapters({
    route,
    canvas,
    touchControls,
    allowsPointerLock: () => !inventoryOpen && !tradeOpen && !brewingOpen && !paused,
    uiModalOpen: () => inventoryOpen || tradeOpen || brewingOpen,
  })
  const {
    storageContext,
    runStorage,
    settingsWrites,
    audio,
    endAudio,
    weatherAudio,
    queueEndAudio,
    placementAudio,
    loadedSession,
    sessionMetadata,
    isCreativeMode,
    initialDimension,
    inputContext,
    redstoneRuntime,
    atlasTexture,
    softwareRenderer,
    worldRenderer,
  } = adapters
  reportLoading({ kind: 'preparing', stage: 'generation', progress: 0.25 })
  let playerSettingsWrites = initialPlayerSettingsWrites(adapters.playerSettings)
  const onboarding = installHostOnboarding(sessionOnboarding, () => playerSettingsWrites.applied.bindings)
  const hostMusic = setUpHostMusic(adapters.audioBackend)
  if (hostMusic._tag === 'failed') {
    failBoot('music asset decoding failed', hostMusic.failure)
    return
  }
  const { music } = hostMusic

  type Dimension = SessionState['dimension']

  // -------------------------------------------------------------------------
  // 2a. The generated world, shared by gameplay and rendering
  // -------------------------------------------------------------------------
  //
  // ONE CONSTRUCTION. The gameplay adapter and the renderer-facing worldgen
  // store returned here wrap the same store instance, so a mined block cannot
  // disappear from collision while remaining visible (or vice versa).
  const restoredWorkstations = Option.isSome(loadedSession)
    ? loadedSession.value.state.workstations
    : undefined
  restoreWorkstationMetadata({
    loadedSession,
    restoredWorkstations,
    metadataStore: { customNames, enchantedItems, containerMetadataLocation },
  })
  const restoredRespawnLocation = restoreHostRespawnLocation(restoredWorkstations?.respawn)
  if (Result.isFailure(restoredRespawnLocation)) {
    failBoot('respawn location decoding failed', restoredRespawnLocation.failure)
    return
  }
  respawnLocation = restoredRespawnLocation.success
  const sessionWorldResult = await initializeSessionWorld({
    loadedSession,
    initialDimension,
    worldSeed: WORLD_SEED,
    loadSavedChunks: (session, dimension, fallback) => runStorage(
      Effect.provide(makeSessionChunkSource(session, dimension, fallback), storageContext),
    ),
    makeWorld: ({ seed, chunkSource, dimension }) => Effect.runPromise(
      makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension }),
    ),
    restoreEntities: (targetWorld, roster) => Effect.runSync(
      targetWorld.entities.restore(roster as Parameters<typeof targetWorld.entities.restore>[0]),
    ),
    snapshotEntities: (targetWorld) => Effect.runSync(targetWorld.entities.snapshot),
    droppedItemLifetime,
    droppedItemMetadata,
    droppedItemMetadataKey,
    droppedItemMetadataFromBehaviour,
  })
  if (Result.isFailure(sessionWorldResult)) {
    failBoot('saved entity rosters could not be merged', sessionWorldResult.failure)
    return
  }
  const {
    activeSeed,
    initialKnownChunks,
    restored,
    world: generatedWorld,
    chunkSourceFor,
    entities: initialEntities,
    snapshotEntityRosters,
  } = sessionWorldResult.success
  enchantmentSeed = restoredWorkstations?.enchantmentSeed ?? activeSeed
  // Read before the owners exist: the generated spawn seeds a new session's
  // player owner and stays the respawn fallback.
  const initialSpawnPose = await Effect.runPromise(generatedWorld.player.pose)
  const initialSpawnDimension = await Effect.runPromise(generatedWorld.player.dimension)
  const loadedSessionState = Option.isSome(loadedSession) ? loadedSession.value.state : undefined
  const time = await Effect.runPromise(makeTimeService())
  const weather = await Effect.runPromise(makeWeatherService())
  // The owners are the only store of the player, its storage, vitals,
  // entities, villager trades and the brewing stand, so the loaded session (or
  // the generated world) seeds them here and nothing restores them later.
  const ownerInitialState = gameplayOwnerInitialState(
    loadedSessionState,
    {
      pose: initialSpawnPose,
      dimension: initialSpawnDimension,
      storage: await Effect.runPromise(generatedWorld.inventory.storageSnapshot),
      vitals: await Effect.runPromise(generatedWorld.vitals.snapshot),
    },
    initialEntities,
  )
  if (Result.isFailure(ownerInitialState)) {
    failBoot('saved player pose decoding failed', ownerInitialState.failure)
    return
  }
  const gameplayOwners = gameplayOwnerRegistrations(ownerInitialState.success)
  if (Result.isFailure(gameplayOwners)) {
    failBoot('gameplay owner registration failed', gameplayOwners.failure)
    return
  }
  // The one registry behind the coordinator's commits and gameplay's
  // block-state reads, so a state rule reads what its commit is checked against.
  const hostChunkStores: ChunkStoreRegistryApi = {
    // `getOrCreateDimensionChunkContext` is declared further down. This is
    // safe because mc-sim calls `forDimension` only on observe and commit, and
    // the gameplay block-state port only inside a frame stage, never while
    // either is being built.
    forDimension: (dimension) => getOrCreateDimensionChunkContext(dimension).chunkStore,
  }
  const hostWorldWriteExit = await Effect.runPromiseExit(
    Effect.flatMap(
      Schema.decodeEffect(WorldIdSchema)(sessionId),
      (worldId) => makeHostWorldWrite({
        world: worldId,
        owners: gameplayOwners.success,
        chunkStores: hostChunkStores,
      }),
    ),
  )
  if (Exit.isFailure(hostWorldWriteExit)) {
    failBoot('world commit coordinator creation failed', Cause.squash(hostWorldWriteExit.cause))
    return
  }
  const hostWorldWrite = hostWorldWriteExit.value
  const ownerIds: OwnerBackedOwnerIds = {
    player: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitals: GAMEPLAY_VITALS_OWNER_ID,
    entities: GAMEPLAY_ENTITIES_OWNER_ID,
  }
  // From here on the generated world's player, inventory, vitals and entities
  // are reached only through these (I1): the views for host code, the stage
  // adapters for the registration Context.
  const ownerBacked = await Effect.runPromise(makeOwnerBackedHost({
    coordinator: hostWorldWrite.coordinator,
    world: generatedWorld,
    ownerIds,
  }))
  const world = {
    chunkStore: generatedWorld.chunkStore,
    worldgenChunkStore: generatedWorld.worldgenChunkStore,
    ...ownerBacked.views,
  }
  const { debugOverlay, dispose: disposeDebugOverlay } = createHostDebugOverlay({
    gameShell,
    player: world.player,
    time,
    worldRenderer,
    bindToggle: adapters.bindDebugOverlayToggle,
  })
  // Containers are not owner state, so they are still restored locally.
  await restoreInitialWorld(loadedSessionState, isCreativeMode, {
    restoreContainerStorage: (state) =>
      Effect.runPromise(world.inventory.restoreContainerStorage(state.containerStorage)),
    addCreativeStartingItems: () => addHostCreativeStartingItems(world.inventory),
  })
  // A WorldWriteBatch names its dimension by the branded DimensionId. Every
  // host Dimension is a DimensionIdSchema input, so the three ids are decoded
  // once here and a decode failure stops the boot like any other.
  const dimensionIdsExit = await Effect.runPromiseExit(Effect.all({
    overworld: Schema.decodeEffect(DimensionIdSchema)('overworld'),
    nether: Schema.decodeEffect(DimensionIdSchema)('nether'),
    end: Schema.decodeEffect(DimensionIdSchema)('end'),
  }))
  if (Exit.isFailure(dimensionIdsExit)) {
    failBoot('dimension id decoding failed', Cause.squash(dimensionIdsExit.cause))
    return
  }
  const dimensionIds = dimensionIdsExit.value
  const writeBlocksThroughPort = createHostBlockWriter(hostWorldWrite, dimensionIds)
  const gameplayBrewingService = await Effect.runPromise(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
  const gameplayEventContext = await Effect.runPromise(Layer.buildWithScope(
    DomainEventBusLayer(Schema.decodeUnknownSync(EventSubscriberCapacitySchema)(256)),
    gameplayScope,
  ))
  // The one set of commit services every reader of the gameplay owners shares.
  const gameplayCommit: GameplayCommitServices = {
    coordinator: hostWorldWrite.coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
    droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
    brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
    brewingService: gameplayBrewingService,
    eventBus: Context.get(gameplayEventContext, DomainEventBus),
  }
  // State reads and stateful edits (doors, stairs, crop ages, saplings) for
  // the gameplay stages, committed through the same coordinator.
  const gameplayBlockStateWorld = makeHostGameplayBlockStateWorld({
    coordinator: hostWorldWrite.coordinator,
    chunkStores: hostChunkStores,
    dimensionIds,
  })
  const snapshotGameplayVillagerTrades = gameplayCommit.coordinator
    .snapshot(GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GameplayVillagerTradeSnapshotSchema)
    .pipe(Effect.map(({ state }) => state))
  const snapshotGameplayBrewing = gameplayBrewingService.snapshot
    .pipe(Effect.provideService(WorldCommitCoordinator, gameplayCommit.coordinator))
  // The survival-hunger stage ticks the vitals owner itself (I4); host code
  // reaches the same runtime through `gameplayState.survivalHunger`.
  const gameplayState = await Effect.runPromise(makeGameplayFrameStateForOwner({
    coordinator: hostWorldWrite.coordinator,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
  }))
  const villagerResidents = createHostVillagerResidents(loadedSession)
  await restoreLoadedSessionServices(loadedSessionState, {
    restoreTime: (state) => Effect.runPromise(time.restore(state.time)),
    restoreWeather: (state) => Effect.runPromise(weather.restore(state.weather)),
    // Also sets the frame state's movement and modifier caches, which seeding
    // the status-effects owner alone would leave at their defaults.
    restoreStatusEffects: (state) =>
      Effect.runPromise(restoreStatusEffects(gameplayState, state.statusEffects, gameplayCommit)),
    restoreEnderDragon: (state) =>
      Effect.runPromise(gameplayState.enderDragonEncounter.restore(state.end.dragon)),
  })
  const loadedEndState = Option.isSome(loadedSession) ? loadedSession.value.state.end : undefined
  const endPortalFrames = createHostEndPortalFrames(loadedEndState)
  let endPortalComplete = loadedEndState?.portalComplete ?? false
  let exitPortalMaterialized = loadedEndState?.exitPortalMaterialized ?? false
  let dragonEggRewarded = loadedEndState?.dragonEggRewarded ?? false
  let witherRuntimeState = restoreWitherRuntime(
    Option.isSome(loadedSession) ? loadedSession.value.state.wither : undefined,
  )
  let witherRevision = 0
  let nextWitherCommand = 0
  let authoritativeEnderDragonSnapshot = Effect.runSync(gameplayState.enderDragonEncounter.snapshot)
  let enderDragonRevision = 0
  let nextEnderDragonCommand = 0
  const endDragonSnapshot = () => selectHostDragonSnapshot(
    multiplayer !== undefined,
    gameplayState.enderDragonEncounter.snapshot,
    authoritativeEnderDragonSnapshot,
  )
  const endDragonPosition = (): SessionPosition => endDragonPositionOf(endDragonSnapshot())

  const { presentWeather, presentWeatherRuntime } = createHostWeatherPresentation({
    canvas,
    time,
    worldRenderer,
    weatherAudio,
    adapters,
    activeSeed,
    getAuthoritativeLightning: () => authoritativeLightning,
    getDimension: () => currentChunkContext.dimension,
  })
  presentWeather(Effect.runSync(weather.snapshot))

  const dimensionContexts = new Map<Dimension, DimensionChunkContext>()
  const initialChunkContextExit = Effect.runSyncExit(makeDimensionChunkContext(worldRenderer, initialDimension, world))
  if (Exit.isFailure(initialChunkContextExit)) {
    failBoot('chunk renderer attachment failed', Cause.squash(initialChunkContextExit.cause))
    return
  }
  const initialChunkContext = initialChunkContextExit.value
  dimensionContexts.set(initialDimension, initialChunkContext)
  let currentChunkContext = initialChunkContext
  const {
    leverStates,
    comparatorModes,
    observerInputs,
    observerPulses,
    poweredRails,
    pressurePlateOccupancy,
    redstoneLampTransitionLog,
  } = createHostRedstoneState(loadedSession)
  const { vehicleService, vehicleList, vehicleById, replaceVehicle, applyAuthoritativeVehicle, localVehicleOccupant } = createHostVehicles({
    loadedSession,
    getMountedVehicleId: () => mountedVehicleId,
    setMountedVehicleId: (value) => { mountedVehicleId = value },
    getMultiplayerPlayer: () => multiplayer?.query.player,
  })
  let mountedVehicleId: string | undefined = Option.isSome(loadedSession)
    ? loadedSession.value.state.mountedVehicleId ?? undefined
    : undefined
  let vehicleControls = { throttle: 0, steering: 0 }
  let fishingSession: FishingSession | undefined
  let fishingWater: { readonly dimension: Dimension; readonly position: SessionPosition } | undefined
  let fishingResult = 'idle'
  let networkFishingState: { readonly phase: 'idle' | 'waiting' | 'bite' | 'escaped'; readonly result: string } = { phase: 'idle', result: 'idle' }
  let nextFishingRoll = 1
  let swimmingState = initialPlayerSwimmingRuntimeState()
  let footstepRuntimeState = initialFootstepRuntimeState()
  const furnaceStates = createFurnaceStates(loadedSession)
  const portalStates = createPortalStates(loadedSession)
  let activeFurnaceKey: string | undefined
  let activeChestId: string | undefined
  let redstoneDirty = true

  const getOrCreateDimensionChunkContext = createDimensionChunkContextResolver(
    dimensionContexts, worldRenderer, activeSeed, chunkSourceFor,
  )

  const currentChunkStore = createActiveChunkStore(world.chunkStore, () => currentChunkContext)

  let dirtyGeneration = 0
  let savedGeneration = 0
  let debounceTimer: number | undefined

  // Every world read or write from outside the frame fiber goes through this:
  // DOM handlers and QA operations are queued for the next frame boundary, and
  // work that cannot wait for a frame (saves, the hidden-tab pump) runs under
  // the frame lock. Queued writes have no typed failure; a throw in one is a
  // defect that stops the loop like any other frame defect.
  const frameBoundary = Effect.runSync(makeFrameBoundary<never>())
  const deferToFrameBoundary = (work: () => void): void => {
    frameBoundary.enqueue(Effect.sync(work))
  }
  const saveCoordinator = createSessionSaveCoordinator<SessionState>({
    initialKnownChunks,
    snapshotResidents: () => snapshotHostResidents([...dimensionContexts.values()]),
    currentGeneration: () => dirtyGeneration,
    // Taken under the frame lock, so it never reads the owners mid-frame.
    snapshotState: () => Effect.runPromise(frameBoundary.outsideFrame(snapshotHostSession({
      seed: activeSeed,
      owned: () => snapshotOwnedSessionState(hostWorldWrite.coordinator, ownerIds, snapshotEntityRosters),
      containerStorage: world.inventory.containerStorageSnapshot,
      time: time.snapshot,
      weather: weather.snapshot,
      levers: () => [...leverStates.values()],
      furnaces: () => [...furnaceStates.values()],
      portals: () => [...portalStates.values()],
      villagers: () => [...villagerResidents.values()],
      trades: snapshotGameplayVillagerTrades,
      brewing: snapshotGameplayBrewing,
      statusEffects: () => snapshotStatusEffects(gameplayState, gameplayCommit),
      wither: () => snapshotWitherRuntime(witherRuntimeState),
      fishing: () => snapshotHostFishing({
        result: fishingResult,
        session: fishingSession,
        water: fishingWater,
        isMultiplayer: multiplayer !== undefined,
        networkPhase: networkFishingState.phase,
      }),
      vehicles: vehicleList,
      mountedVehicleId: () => mountedVehicleId,
      end: () => ({
        frames: [...endPortalFrames.values()],
        portalComplete: endPortalComplete,
        dragon: endDragonSnapshot(),
        exitPortalMaterialized,
        dragonEggRewarded,
      }),
      enchantmentSeed: () => enchantmentSeed,
      customNames,
      enchantedItems,
      deathDropDimension: () => deathDropDimension,
      respawn: () => respawnLocation,
    }))),
    publish: ({ state, chunks }) =>
      runStorage(
        Effect.provide(
          saveSession({
            sessionId,
            revision: crypto.randomUUID(),
            metadata: sessionMetadata,
            state,
            chunks,
          }),
          storageContext,
        ),
      ).then(() => undefined),
    onPublished: (publishedGeneration) => advanceHostSavedGeneration(
      mutableState(() => savedGeneration, (value) => { savedGeneration = value }), publishedGeneration,
    ),
    onFailure: reportHostPersistenceFailure,
  })
  let markSessionDirty = (): void => {}
  const spawnPose = await Effect.runPromise(world.player.pose)
  const STREAM_RADIUS_CHUNKS = configureHostWorldCanvas(canvas, activeSeed, restored !== undefined, softwareRenderer)
  let chunksStreamedIn = 0
  let chunksDropped = 0
  const { streamAround, retainDimensionResidents } = makeChunkStreaming({
    streamRadiusChunks: STREAM_RADIUS_CHUNKS,
    activeSeed,
    canvas,
    coordinator: hostWorldWrite.coordinator,
    villagerResidents,
    saveCoordinator,
    getMarkSessionDirty: () => markSessionDirty,
    markRedstoneDirty: () => { redstoneDirty = true },
    getChunksStreamedIn: () => chunksStreamedIn,
    setChunksStreamedIn: (count) => { chunksStreamedIn = count },
    getChunksDropped: () => chunksDropped,
    setChunksDropped: (count) => { chunksDropped = count },
  })

  const redstoneContainerRuntime = makeHostRedstoneContainerRuntime({
    dimensionContexts,
    world: { inventory: world.inventory, entities: ownerBacked.entityManager },
    writeBlocks: writeBlocksThroughPort,
    leverStates,
    comparatorModes,
    observerInputs,
    observerPulses,
    pressurePlateOccupancy,
    poweredRails,
    getSimulationElapsedSecs: () => simulationElapsedSecs,
    isMultiplayer: () => multiplayer !== undefined,
    setRedstoneDirty: (dirty) => { redstoneDirty = dirty },
    redstoneRuntime,
    customNames,
    enchantedItems,
    droppedItemMetadata,
    containerMetadataKey,
    copyItemMetadata,
    deleteItemMetadata,
    droppedItemMetadataKey,
    getFramesTotal: () => ticksTotal,
    asBlockPosition,
    leverKeyOf,
  }, () => markSessionDirty)
  const {
    syncRedstoneSnapshot,
    containerIdForStorageBlock,
    applyHopperTransfer,
    applyDispenserTrigger,
    applyDropperTrigger,
    applyPoweredPistonTransition,
  } = redstoneContainerRuntime

  reportLoading({ kind: 'preparing', stage: 'generation', progress: 0.5 })
  const initialStreamExit = await Effect.runPromiseExit(
    streamAround(currentChunkContext, spawnPose.feetPosition.x, spawnPose.feetPosition.z),
  )
  if (Exit.isFailure(initialStreamExit)) {
    failBoot('initial chunk streaming failed', Cause.squash(initialStreamExit.cause))
    return
  }
  reportLoading({ kind: 'preparing', stage: 'render-preparation', progress: 0.75 })

  const uiFrameState = Effect.runSync(makeUiFrameState)

  // -------------------------------------------------------------------------
  // 2c. gameplayModule, and the four services it requires
  // -------------------------------------------------------------------------
  //
  // `gameplayModule` is `GameModule<..., ChunkStore | EntityManager |
  // InventoryService | PlayerService>`. Until mx-gameplay shipped complete
  // in-memory implementations of all four, this file's own header recorded the
  // wall correctly: the only implementations in the organisation were
  // `test/support/*-double.ts`, none exported, and composing them would be
  // 「偽物のモジュールを4つ作って合成すれば、検証されるのは偽物である」.
  //
  // WHAT CHANGED IS NOT THAT RULE. Those four are now real services on
  // mx-gameplay's PUBLIC API — every member implemented, no `dieMessage`, and
  // mc-compose is allowed to import mx-gameplay. Nothing here reaches past it.
  //
  const playerApi = world.player
  installHostAudioListener(adapters, playerApi)
  const inputApi = Context.get(inputContext, InputService)
  const hostGamepad = makeHostGamepadInput(inputApi, browserGamepadSource(navigator))
  const simState = await Effect.runPromise(makeSimFrameState)
  let environmentalContactDamageState = INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE
  let simulationElapsedSecs = 0
  const { isGameplayBlockSolid, simPhysicsConfig } = createHostPhysics(currentChunkStore, {
    stepHeight: PLAYER_STEP_HEIGHT_M,
    walkSpeed: WALK_SPEED_M_PER_S,
    jumpSpeed: JUMP_SPEED_M_PER_S,
  })
  const { isStandingOnCell, environmentalContactCellsForPose, environmentalContactsForPose } =
    createHostEnvironmentalContacts(currentChunkStore)
  const resetSimState = (physicsEnabled: boolean): void => resetHostSimState({
    resetBowUse,
    resetEnvironmentalContactDamage: () => { environmentalContactDamageState = INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE },
    pendingMiningToolDamage,
    pendingBlockBreakConfirmations,
    simState,
    simPhysicsConfig,
  }, physicsEnabled)
  const alignActiveDimension = (dimension: Dimension): boolean => alignHostDimension({
    getCurrent: () => currentChunkContext,
    setCurrent: (context) => { currentChunkContext = context },
    getOrCreate: getOrCreateDimensionChunkContext,
    retainResidents: retainDimensionResidents,
    worldRenderer,
    markRedstoneDirty: () => { redstoneDirty = true },
  }, dimension)
  let blockBreakCounters: BlockBreakCounters = EMPTY_BLOCK_BREAK_COUNTERS
  let placementsRequested = 0
  let nativeInputQueue: NativeInputQueueState = EMPTY_NATIVE_INPUT_QUEUE
  const handleNativeMouseDown = createHostMouseDown(canvas, () => nativeInputQueue, (state) => { nativeInputQueue = state })
  window.addEventListener('mousedown', handleNativeMouseDown, true)
  let nextItemUseRequestId = 0
  const pendingFurnaceAdvances = new Map<string, string>()
  const deferredFurnaceAdvanceSecs = new Map<string, number>()
  let nextBlockUseRequestId = 0
  let nextBlockPlacementRequestId = 0
  let nextMeleeAttackRequestId = 0

  // THE FRAME STATE IS BUILT HERE, not inside `gameplayModule`, and that is the
  // whole reason breaking works. `gameplayStages` takes the state as an
  // argument — `makeGameplayStages` builds a private one — and `pendingBreaks`
  // is an INBOX the host fills. mx-gameplay's own header says so: "Input
  // belongs to mc-render and reaches the rules as a request to act on a
  // position."
  //
  // A host that used `gameplayModule` directly would get stages that drain an
  // inbox nobody can reach, which is the 「callable but unreachable」 state that
  // repository has had to correct more than once.
  const {
    syncPortalCandidatesFor,
    syncPortalCandidateSnapshots,
    registerPortal,
    materializePortal,
    applyPortalTravels,
    portalLandingSearchBlocks: PORTAL_LANDING_SEARCH_BLOCKS,
  } = createHostGameEvents({
    gameplayState,
    portalStates,
    playerApi,
    getOrCreateDimensionChunkContext,
    writeBlocksThroughPort,
    onChunkStreamedIn: () => incrementHostChunkCount(
      mutableState(() => chunksStreamedIn, (value) => { chunksStreamedIn = value }),
    ),
    markSessionDirty: () => markSessionDirty(),
  })
  Effect.runSync(syncPortalCandidateSnapshots())
  const observedMobDrops: Array<MobDropEvent & { readonly renderId: string }> = []
  let nextMobDropId = 0
  let lastObservedItemUse: ItemUseResult | undefined
  type PendingItemUse =
    | {
        readonly kind: 'ignition'
        readonly slotIndex: number
        readonly heldItem: IgnitionItemType
        readonly dimension: Dimension
      }
    | { readonly kind: 'till'; readonly slotIndex: number; readonly heldItem: HoeItemType }
    | { readonly kind: 'plant'; readonly slotIndex: number; readonly dimension: Dimension }
    | {
        readonly kind: 'harvest'
        readonly dimension: Dimension
        readonly position: { readonly x: number; readonly y: number; readonly z: number }
      }
    | { readonly kind: 'eat'; readonly slotIndex: number }
    | { readonly kind: 'brewing'; readonly action: 'insert'; readonly item: string }
    | { readonly kind: 'brewing'; readonly action: 'collect' | 'drink' }
  const pendingItemUses = new Map<string, PendingItemUse>()
  let bowUseState: BowUseState = IDLE_BOW_USE
  let projectileRuntimeState = initialProjectileRuntimeState()
  let eyeOfEnderRuntimeState = initialEyeOfEnderRuntimeState()
  let nextEyeOfEnderBreaks: boolean | undefined
  const bowInteractionLocked = (): boolean => isHostBowInteractionLocked(bowUseState)
  const resetBowUse = (): void => resetHostBowUse(gameplayState, () => { bowUseState = IDLE_BOW_USE })
  const pendingBlockUses = new Map<
    string,
    { readonly dimension: Dimension; readonly position: { readonly x: number; readonly y: number; readonly z: number } }
  >()
  const pendingBlockPlacements = new Map<
    string,
    {
      readonly dimension: Dimension
      readonly item: GameplayItemType
      readonly position: { readonly x: number; readonly y: number; readonly z: number }
    }
  >()
  const pendingWitherSummonChecks: Array<{
    readonly dimension: Dimension
    readonly item: 'wither_skeleton_skull'
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
  }> = []
  const pendingMiningToolDamage: Array<{
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly blockId: number
    readonly slotIndex: number
    readonly item: 'wooden_pickaxe' | 'stone_pickaxe' | 'iron_pickaxe' | 'diamond_pickaxe'
  }> = []
  const pendingBlockBreakConfirmations: Array<{
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly blockId: number
  }> = []

  const multiplayerConnection = await connectMultiplayer({
    sessionId,
    search: window.location.search,
    href: window.location.href,
    getSessionStorage: () => window.sessionStorage,
    getLocalStorage: () => window.localStorage,
    failBoot,
  })
  if (multiplayerConnection.status === 'failed') return
  const {
    multiplayer,
    multiplayerInboundStage,
    multiplayerOutboundStage,
    requiredSleepRatio,
  } = multiplayerConnection
  let authoritativeLightning: Readonly<{ sequence: number; at: Vec3; expiresAtSecs: number }> | undefined
  const multiplayerEntities = new Map<string, AuthoritativeEntityState>()
  type MultiplayerInventorySelection = Readonly<{
    source: number
    remaining: number
    mode: 'all' | 'split'
  }>
  let multiplayerInventorySelection: MultiplayerInventorySelection | null = null
  let queuedPlayerDamages: QueuedPlayerDamage[] = []
  let pendingCrafting: {
    readonly commandId: string
    readonly acceptedRevision: number | null
  } | null = null
  let activeBrewingStandAt: { readonly x: number; readonly y: number; readonly z: number } | undefined
  let closeChestOnFacilityIdle = false
  let networkSleepState: SleepClientState = initialSleepClientState()
  let nextSleepRequest = 1
  let appliedNightSkipRevision: number | null = null
  let multiplayerRejection = ''
  let multiplayerHandshakeComplete = false
  let multiplayerClosed = false
  let lastPlayerMoveSentAt = Number.NEGATIVE_INFINITY
  let lastPlayerMoveSent: {
    readonly world: WorldId
    readonly at: { readonly x: number; readonly y: number; readonly z: number }
    readonly facing: { readonly yawRadians: number; readonly pitchRadians: number }
  } | undefined

  const multiplayerClientContext: MultiplayerClientContext = {
    multiplayer,
    ui: {
      canvas,
      multiplayerStatus,
      multiplayerChat,
      multiplayerChatLog,
      multiplayerChatForm,
      multiplayerChatInput,
    },
    state: {
      get inventoryOpen() { return inventoryOpen },
      set inventoryOpen(value) { inventoryOpen = value },
      get inventoryMode() { return inventoryMode },
      set inventoryMode(value) { inventoryMode = value },
      get tradeOpen() { return tradeOpen },
      set tradeOpen(value) { tradeOpen = value },
      get activeVillagerId() { return activeVillagerId },
      set activeVillagerId(value) { activeVillagerId = value },
      get brewingOpen() { return brewingOpen },
      set brewingOpen(value) { brewingOpen = value },
      get brewingStatus() { return brewingStatus },
      set brewingStatus(value) { brewingStatus = value },
      get tradeStatus() { return tradeStatus },
      set tradeStatus(value) { tradeStatus = value },
      get enchantmentSeed() { return enchantmentSeed },
      set enchantmentSeed(value) { enchantmentSeed = value },
      get anvilName() { return anvilName },
      set anvilName(value) { anvilName = value },
      get anvilStatus() { return anvilStatus },
      set anvilStatus(value) { anvilStatus = value },
      get enchantingStatus() { return enchantingStatus },
      set enchantingStatus(value) { enchantingStatus = value },
      get customNames() { return customNames },
      get enchantedItems() { return enchantedItems },
      get eyeOfEnderRuntimeState() { return eyeOfEnderRuntimeState },
      set eyeOfEnderRuntimeState(value) { eyeOfEnderRuntimeState = value },
      get sleepRuntimeState() { return sleepRuntimeState },
      set sleepRuntimeState(value) { sleepRuntimeState = value },
      get witherRevision() { return witherRevision },
      set witherRevision(value) { witherRevision = value },
      get witherRuntimeState() { return witherRuntimeState },
      set witherRuntimeState(value) { witherRuntimeState = value },
      get authoritativeEnderDragonSnapshot() { return authoritativeEnderDragonSnapshot },
      set authoritativeEnderDragonSnapshot(value) { authoritativeEnderDragonSnapshot = value },
      get enderDragonRevision() { return enderDragonRevision },
      set enderDragonRevision(value) { enderDragonRevision = value },
      get redstoneDirty() { return redstoneDirty },
      set redstoneDirty(value) { redstoneDirty = value },
      get leverStates() { return leverStates },
      get poweredRails() { return poweredRails },
      get fishingResult() { return fishingResult },
      set fishingResult(value) { fishingResult = value },
      get networkFishingState() { return networkFishingState },
      set networkFishingState(value) { networkFishingState = value },
      get furnaceStates() { return furnaceStates },
      get activeFurnaceKey() { return activeFurnaceKey },
      set activeFurnaceKey(value) { activeFurnaceKey = value },
      get activeChestId() { return activeChestId },
      set activeChestId(value) { activeChestId = value },
      get selectedHotbarIndex() { return selectedHotbarIndex },
      set selectedHotbarIndex(value) { selectedHotbarIndex = value },
      get chestStatus() { return chestStatus },
      set chestStatus(value) { chestStatus = value },
      get furnaceStatus() { return furnaceStatus },
      set furnaceStatus(value) { furnaceStatus = value },
      get authoritativeLightning() { return authoritativeLightning },
      set authoritativeLightning(value) { authoritativeLightning = value },
      get multiplayerEntities() { return multiplayerEntities },
      get multiplayerInventorySelection() { return multiplayerInventorySelection },
      set multiplayerInventorySelection(value) { multiplayerInventorySelection = value },
      get queuedPlayerDamages() { return queuedPlayerDamages },
      set queuedPlayerDamages(value) { queuedPlayerDamages = value },
      get pendingCrafting() { return pendingCrafting },
      set pendingCrafting(value) { pendingCrafting = value },
      get activeBrewingStandAt() { return activeBrewingStandAt },
      set activeBrewingStandAt(value) { activeBrewingStandAt = value },
      get closeChestOnFacilityIdle() { return closeChestOnFacilityIdle },
      set closeChestOnFacilityIdle(value) { closeChestOnFacilityIdle = value },
      get networkSleepState() { return networkSleepState },
      set networkSleepState(value) { networkSleepState = value },
      get nextSleepRequest() { return nextSleepRequest },
      set nextSleepRequest(value) { nextSleepRequest = value },
      get appliedNightSkipRevision() { return appliedNightSkipRevision },
      set appliedNightSkipRevision(value) { appliedNightSkipRevision = value },
      get multiplayerRejection() { return multiplayerRejection },
      set multiplayerRejection(value) { multiplayerRejection = value },
      get multiplayerHandshakeComplete() { return multiplayerHandshakeComplete },
      set multiplayerHandshakeComplete(value) { multiplayerHandshakeComplete = value },
      get multiplayerClosed() { return multiplayerClosed },
      set multiplayerClosed(value) { multiplayerClosed = value },
      get lastPlayerMoveSentAt() { return lastPlayerMoveSentAt },
      set lastPlayerMoveSentAt(value) { lastPlayerMoveSentAt = value },
      get lastPlayerMoveSent() { return lastPlayerMoveSent },
      set lastPlayerMoveSent(value) { lastPlayerMoveSent = value },
    },
    services: {
      deferToFrameBoundary,
      world,
      gameplayState,
      gameplayCommit,
      playerApi,
      time,
      weather,
      currentChunkContext: () => currentChunkContext,
      getOrCreateDimensionChunkContext,
      leverKeyOf,
      vehicleById,
      vehicleService,
      applyAuthoritativeVehicle,
      alignActiveDimension: (dimension) => { alignActiveDimension(dimension) },
      resetSimState,
      presentWeather,
      queueEndAudio,
      craftingStaleRetryLimit: CRAFTING_STALE_RETRY_LIMIT,
    },
    callbacks: {
      getInventoryInteraction: () => inventoryInteraction,
      renderPlayerUi: () => renderPlayerUi(),
      renderTradeUi: () => renderTradeUi(),
      renderBrewingUi: () => renderBrewingUi(),
      setInventoryOpen: (open) => setInventoryOpen(open),
    },
  }
  const multiplayerClientApi = createMultiplayerClient(multiplayerClientContext)
  const {
    enqueueMultiplayerPlayerMove,
    drainMultiplayerInbound,
    sendVitalsCommand,
    sendPortalUseCommand,
    sendEndProgressCommand,
    sendToggleLeverCommand,
    sendInventoryCommand,
    sendInventorySelection,
    sendVillagerTradeCommand,
    sendEntityCommand,
    sendFacilityCommand,
    pumpPlayerDamage,
    drainPlayerDamageInbound,
    requestCrafting,
    drainCraftingInbound,
    requestBrewing,
    drainBrewingInbound,
    requestAnvil,
    drainAnvilInbound,
    requestEnchanting,
    drainEnchantingInbound,
    requestIdFor,
  } = multiplayerClientApi

  const services = makeHostServiceContext({
    time,
    player: ownerBacked.stagePlayer,
    vehicles: vehicleService,
    entities: ownerBacked.entityManager,
    chunkStore: currentChunkStore,
    worldWrite: hostWorldWrite.port,
    inputContext: adapters.inputContext,
    redstoneContext: adapters.redstoneContext,
  })

  // -------------------------------------------------------------------------
  // 3. Composition
  // -------------------------------------------------------------------------

  const screenshotDrawPort = makeScreenshotDrawPort(adapters.worldRenderer, screenshots.runtime)

  const composedExit = await Effect.runPromiseExit(
    Effect.flatMap(
      registerHostModules({
        services,
        renderQuality: adapters.renderQuality,
        draw: screenshotDrawPort,
        chunkSync: activeDimensionChunkSync(() => currentChunkContext),
        uiFrameState,
        simState,
        gameplayState,
        gameplayCommit,
        gameplayBlockStateWorld,
        isActiveDimension: (dimension) => dimension === currentChunkContext.dimension,
        poweredRails,
        leverKeyOf,
        getMountedVehicleId: () => mountedVehicleId,
        setMountedVehicleId: (id) => {
          mountedVehicleId = id
        },
        getVehicleControls: () => vehicleControls,
        multiplayer,
        isCreativeMode,
      }),
      (modules) => composeGame(modules),
    ),
  )

  if (Exit.isFailure(composedExit)) {
    failBoot('module registration or composeGame failed', Cause.squash(composedExit.cause))
    return
  }

  const game = composedExit.value

  // One composed order, run as two groups: the simulation stages once per
  // fixed 20 Hz tick and the presentation stages once per render frame.
  const stageSplit = splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON)
  if (Result.isFailure(stageSplit)) {
    failBoot('the composed stages could not be split into tick and frame stages', stageSplit.failure)
    return
  }
  const { tickStages, frameStages } = stageSplit.success

  reportHostComposition(game, stageList)

  // -------------------------------------------------------------------------
  // 4. Screens
  // -------------------------------------------------------------------------

  // `document` satisfies mx-ui's `DomElementFactory` without a cast — that is
  // the property `mx-ui/application/dom-surface.ts` was designed around, and
  // the parent is an argument because mx-ui never goes looking for a document
  // (docs/public-api.md §4-1).
  //
  // mx-ui exposes UiMount, but this host also owns specialized furnace, chest,
  // anvil, enchanting, and trade overlays, so it composes those screens here.
  const { hud, inventoryView, furnaceView, chestView, anvilView, enchantingView, crosshair, statusEffectsHud, swimmingHud, projectileHud, sleepHud } = createHostScreenViews({
    hudParent, inventoryParent, tradeParent, brewingParent,
    onRespawn: () => deferToFrameBoundary(respawnPlayer),
  })

  const { renderTradeUi, setTradeOpen, renderBrewingUi, setBrewingOpen } = createHostWorkstations({
    tradeParent,
    brewingParent,
    canvas,
    state: {
      get tradeOpen() { return tradeOpen },
      set tradeOpen(value) { tradeOpen = value },
      get activeVillagerId() { return activeVillagerId },
      set activeVillagerId(value) { activeVillagerId = value },
      get tradeStatus() { return tradeStatus },
      set tradeStatus(value) { tradeStatus = value },
      get brewingOpen() { return brewingOpen },
      set brewingOpen(value) { brewingOpen = value },
      get brewingStatus() { return brewingStatus },
      set brewingStatus(value) { brewingStatus = value },
      get activeBrewingStandAt() { return activeBrewingStandAt },
      set activeBrewingStandAt(value) { activeBrewingStandAt = value },
      get nextItemUseRequestId() { return nextItemUseRequestId },
      set nextItemUseRequestId(value) { nextItemUseRequestId = value },
      get inventoryOpen() { return inventoryOpen },
      get selectedHotbarIndex() { return selectedHotbarIndex },
      get multiplayerHandshakeComplete() { return multiplayerHandshakeComplete },
    },
    isMultiplayer: () => multiplayer !== undefined,
    getBrewingProtocolFailure: () => multiplayerClientApi.brewingProtocolFailure,
    readVillagerTrades: () => Effect.runSync(snapshotGameplayVillagerTrades),
    readBrewing: () => Effect.runSync(snapshotGameplayBrewing),
    gameplayState,
    inventory: world.inventory,
    playerApi,
    deferToFrameBoundary,
    sendVillagerTradeCommand,
    requestBrewing,
    setPendingBrewingUse: (requestId, pending) => { pendingItemUses.set(requestId, pending) },
    playerIsDead: () => playerIsDead(),
    setInventoryOpen: (open) => setInventoryOpen(open),
    renderCrosshair: () => renderCrosshair(),
    syncTouchControls: () => syncTouchControls(),
    renderPlayerUi: () => renderPlayerUi(),
  })

  let selectedHotbarIndex = 0
  let miningProgress: MiningProgressState | null = null
  let primaryAttackGestureConsumed = false
  const resetPrimaryAttackGesture = (): void => resetHostPrimaryAttack(
    mutableState(() => miningProgress, (value) => { miningProgress = value }),
    mutableState(() => primaryAttackGestureConsumed, (value) => { primaryAttackGestureConsumed = value }),
  )
  const crosshairContext = {
    crosshair,
    getPaused: () => paused,
    isInventoryOpen: () => inventoryOpen,
    isTradeOpen: () => tradeOpen,
    isBrewingOpen: () => brewingOpen,
    getMiningProgress: () => miningProgress,
  }
  const renderCrosshair = (
    nowSecs = Effect.runSync(browserClock.monotonicSecs),
  ): void => {
    renderCrosshairUi(crosshairContext, nowSecs)
  }
  let inventoryFocus: InventoryInteractionTarget = {
    kind: 'slot',
    region: 'hotbar',
    index: selectedHotbarIndex,
  }
  let equipmentActionStatus = ''
  let inventoryDragSource: InventoryDragTarget | undefined
  let furnaceFocus: FurnaceSlotId = 'input'
  let furnaceStatus = ''
  let chestFocus: ChestStorageSlotTarget = { region: 'chest', slot: 0 }
  let chestSelected: ChestStorageSlotTarget | undefined
  let chestStatus = ''
  const inventoryRuntime = createPlayerUiRuntime({
    deferToFrameBoundary,
    document,
    window,
    canvas,
    inventoryParent,
    touchControlsParent,
    swimmingHud,
    documentBody: document.body,
    touchAvailable,
    inventoryPresentations: INVENTORY_PRESENTATIONS,
    inventoryView,
    furnaceView,
    chestView,
    anvilView,
    enchantingView,
    inventoryService: world.inventory,
    worldInventory: world.inventory,
    inventoryStorageSnapshot: world.inventory.storageSnapshot,
    getPlayerPose: () => playerApi.pose,
    getPlayerDimension: () => playerApi.dimension,
    restorePlayerForDimension: (pose, dimension) => playerApi.restore(pose, dimension),
    getOrCreateDimensionChunkContext,
    readBlockAt: (position) => readHostBlockAt(currentChunkStore, position),
    customNames,
    enchantedItems,
    audio,
    getMultiplayer: () => multiplayer !== undefined,
    getPlayerHealthPoints: () => Effect.runSync(world.vitals.view).healthPoints,
    getVitalsDamageSnapshot: () => Effect.runSync(world.vitals.snapshot),
    applyVitalsDamage: (damage) => { Effect.runSync(world.vitals.damage(damage)) },
    restoreVitalsDamage: (vitals) => { Effect.runSync(world.vitals.restore(vitals)) },
    isCreativeMode,
    queuePlayerDamage: (amount, minimumHealthPoints) => queueHostPlayerDamage(
      mutableState(() => queuedPlayerDamages, (value) => { queuedPlayerDamages = value }),
      { amount, minimumHealthPoints },
      pumpPlayerDamage,
    ),
    handleLocalPlayerDeath: () => handleLocalPlayerDeath(),
    setSwimmingState: (state) => { swimmingState = state },
    resetSimState,
    getEntitiesForExplosion: () => Effect.runSync(world.entities.entities),
    setBlockEffect: (position, block) =>
      writeBlocksThroughPort(currentChunkContext.dimension, [{ position, block }]),
    writeBlocks: writeBlocksThroughPort,
    resolveExplosionEffects: (effects) => resolveHostExplosionEffects(ownerBacked.entityManager, effects),
    getActiveSeed: () => activeSeed,
    endPortalFrames,
    endPortalFrameKey,
    getEndPortalComplete: () => endPortalComplete,
    setEndPortalComplete: (complete) => { endPortalComplete = complete },
    getExitPortalMaterialized: () => exitPortalMaterialized,
    getEyeOfEnderRuntimeState: () => eyeOfEnderRuntimeState,
    setEyeOfEnderRuntimeState: (state) => { eyeOfEnderRuntimeState = state },
    getNextEyeOfEnderBreaks: () => nextEyeOfEnderBreaks,
    setNextEyeOfEnderBreaks: (breaks) => { nextEyeOfEnderBreaks = breaks },
    sendEndProgressCommand,
    alignActiveDimension: (dimension) => { alignActiveDimension(dimension) },
    queueEndAudio,
    getBowInteractionLocked: () => bowInteractionLocked(),
    getPaused: () => paused,
    getTouchLookState: () => touchLookState,
    setTouchLookState: (state) => { touchLookState = state },
    clearHeldInput: () => clearHostHeldInput(hostGamepad, inputApi),
    getSwimmingState: () => swimmingState,
    getFishingSession: () => fishingSession,
    setFishingResultState: (result) => { fishingResult = result },
    getInventoryOpen: () => inventoryOpen,
    setInventoryOpenState: (open) => { inventoryOpen = open },
    getInventoryMode: () => inventoryMode,
    setInventoryMode: (mode) => { inventoryMode = mode },
    getActiveChestId: () => activeChestId,
    setActiveChestId: (id) => { activeChestId = id },
    setChestSelected: (target) => { chestSelected = target },
    setChestFocus: (target) => { chestFocus = target },
    setChestStatus: (status) => { chestStatus = status },
    setCloseChestOnFacilityIdle: (close) => { closeChestOnFacilityIdle = close },
    setInventoryFocus: (target) => { inventoryFocus = target },
    setFurnaceFocus: (slot) => { furnaceFocus = slot },
    setFurnaceStatus: (status) => { furnaceStatus = status },
    getEquipmentActionStatus: () => equipmentActionStatus,
    setEquipmentActionStatus: (status) => { equipmentActionStatus = status },
    getInventoryDragSource: () => inventoryDragSource,
    setInventoryDragSource: (source) => { inventoryDragSource = source },
    getMultiplayerInventorySelection: () => multiplayerInventorySelection,
    setMultiplayerInventorySelection: (selection) => { multiplayerInventorySelection = selection },
    hasPendingCrafting: () => pendingCrafting !== null,
    sendInventoryCommand,
    requestCrafting,
    requestAnvil,
    requestEnchanting,
    moveItemMetadata,
    equipmentMetadataKey,
    setEnchantmentSeed: (seed) => { enchantmentSeed = seed },
    getVitalsSnapshot: () => ({ totalExperience: Effect.runSync(world.vitals.snapshot).totalExperience }),
    getInventorySnapshot: () => world.inventory.snapshot,
    restoreVitalsAtExperience: (totalExperience) => restoreHostVitalsAtExperience(world.vitals, totalExperience),
    setAnvilName: (name) => { anvilName = name },
    setAnvilStatus: (status) => { anvilStatus = status },
    setEnchantingStatus: (status) => { enchantingStatus = status },
    getSelectedHotbarIndex: () => selectedHotbarIndex,
    renderHud: (storage, _durabilityBySlot) => renderHostHud({
      render: (viewModel) => hud.render(viewModel),
      getVitals: () => Effect.runSync(world.vitals.snapshot),
      getSelectedHotbarIndex: () => selectedHotbarIndex,
      getActiveEffects: () => Effect.runSync(snapshotStatusEffects(gameplayState, gameplayCommit)).effects,
      statusEffectsHud,
      documentBody: document.body,
    }, storage),
    getTotalExperience: () => Effect.runSync(world.vitals.snapshot).totalExperience,
    getExperienceLevel: () => Effect.runSync(world.vitals.view).experienceLevel,
    getEnchantmentSeed: () => enchantmentSeed,
    getAnvilName: () => anvilName,
    getAnvilStatus: () => anvilStatus,
    getEnchantingStatus: () => enchantingStatus,
    getChestSelected: () => chestSelected,
    getChestFocus: () => chestFocus,
    getChestStatus: () => chestStatus,
    getFurnaceFocus: () => furnaceFocus,
    getFurnaceStatus: () => furnaceStatus,
    getInventoryFocus: () => inventoryFocus,
    getActiveChestContainer: (containerId) => Effect.runSync(world.inventory.containerSnapshot(containerId)),
    transferContainerItem: (request) => world.inventory.transferContainerItem(request),
    containerMetadataKey,
    sameItemMetadata,
    copyItemMetadata,
    deleteItemMetadata,
    getActiveFurnaceState: () => hostActiveFurnaceState(furnaceStates, activeFurnaceKey),
    getActiveFurnaceKey: () => activeFurnaceKey,
    removeInventoryAt: (slot, item, count) => removeHostInventoryAt(world.inventory, slot, item, count),
    addInventoryItem: (item, count) => world.inventory.add(item, count),
    updateActiveFurnaceState: (state) => updateHostFurnaceState(furnaceStates, activeFurnaceKey, state),
    sendFacilityCommand,
    closeTrade: () => setTradeOpen(false),
    isTradeOpen: () => tradeOpen,
    closeBrewing: () => setBrewingOpen(false),
    isBrewingOpen: () => brewingOpen,
    resetPrimaryAttackGesture,
    clearMultiplayerInventorySelection: () => { multiplayerInventorySelection = null },
    markSessionDirty: () => markSessionDirty(),
    getDirtyGeneration: () => dirtyGeneration,
    setDirtyGeneration: (generation) => { dirtyGeneration = generation },
    getSavedGeneration: () => savedGeneration,
    getDebounceTimer: () => debounceTimer,
    setDebounceTimer: (timer) => { debounceTimer = timer },
    scheduleDebounce: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearDebounce: (timer) => window.clearTimeout(timer),
    saveSession: () => requestHostSave({
      dirtyGeneration: () => dirtyGeneration,
      savedGeneration: () => savedGeneration,
      saveStatus: () => saveIndicatorStatus,
      enterSaveState,
      requestSave: () => saveCoordinator.requestSave(),
    }),
    saveDebounceMs: SAVE_DEBOUNCE_MS,
    renderCrosshair: () => renderCrosshair(),
  })
  const {
    inventoryInteraction,
    setInventoryOpen,
    projectedInventoryEnchantedItem,
    inventoryMeleeDamage,
    playerIsDead,
    resetTouchInput,
    syncTouchControls,
    presentSwimmingState,
    setFishingResult,
    targetedBlock,
    fishingEnvironmentAt,
    useEndFeature,
    installInventoryListeners,
    applyPlayerDamage,
    applyWorldExplosion,
  } = inventoryRuntime
  const renderPlayerUi = inventoryRuntime.renderPlayerUi
  let deathDropDimension: SessionState['dimension'] | undefined =
    restoredWorkstations?.deathDropDimension
  const handleLocalPlayerDeath = (): void => handleLocalPlayerDeathUi({
    getPlayerPosition: () => Effect.runSync(world.player.pose).feetPosition,
    getStorageSnapshot: () => Effect.runSync(world.inventory.storageSnapshot),
    customNames,
    enchantedItems,
    getFramesTotal: () => ticksTotal,
    spawnDroppedItems: (drops) => Effect.runSync(spawnDroppedItems(ownerBacked.entityManager, drops)),
    getPlayerDimension: () => Effect.runSync(world.player.dimension),
    droppedItemMetadataKey,
    droppedItemMetadata,
    equipmentMetadataKey,
    restoreEmptyStorage: () => Effect.runSync(world.inventory.restoreStorage(emptyPlayerStorage())),
    getVitalsSnapshot: () => Effect.runSync(world.vitals.snapshot),
    restoreVitals: (vitals) => Effect.runSync(world.vitals.restore(vitals)),
    setDeathDropDimension: (dimension) => {
      deathDropDimension = dimension
    },
    markSessionDirty: () => markSessionDirty(),
  })

  installInventoryListeners()

  const respawnPlayer = createHostRespawn({
    resetPrimaryAttackGesture,
    resetBowUse,
    projectile: mutableState(() => projectileRuntimeState, (value) => { projectileRuntimeState = value }),
    eyeOfEnder: mutableState(() => eyeOfEnderRuntimeState, (value) => { eyeOfEnderRuntimeState = value }),
    mountedVehicleId: mutableState(() => mountedVehicleId, (value) => { mountedVehicleId = value }),
    vehicleById,
    vehicleService,
    localVehicleOccupant,
    fishingSession: mutableState(() => fishingSession, (value) => { fishingSession = value }),
    fishingWater: mutableState(() => fishingWater, (value) => { fishingWater = value }),
    setFishingResult,
    swimmingState: mutableState(() => swimmingState, (value) => { swimmingState = value }),
    presentSwimmingState,
    isMultiplayer: () => multiplayer !== undefined,
    sendRespawn: () => { sendVitalsCommand('respawn') },
    gameplayState,
    observedMobDrops,
    respawnLocation: mutableState(() => respawnLocation, (value) => { respawnLocation = value }),
    getDimension: getOrCreateDimensionChunkContext,
    sleepState: mutableState(() => sleepRuntimeState, (value) => { sleepRuntimeState = value }),
    playerId: () => multiplayer?.query.player ?? 'local',
    player: world.player,
    initialSpawnPose,
    initialSpawnDimension,
    alignActiveDimension,
    deathDropDimension: mutableState(() => deathDropDimension, (value) => { deathDropDimension = value }),
    resetSimState,
    setInventoryOpen,
    syncTouchControls,
    renderPlayerUi,
    markSessionDirty: () => markSessionDirty(),
  })

  renderPlayerUi()
  renderCrosshair()
  syncTouchControls()

  // -------------------------------------------------------------------------
  // 4a. Durable session publication
  // -------------------------------------------------------------------------

  const { requestFlush, requestBackgroundFlush, markSessionDirty: runtimeMarkSessionDirty } = inventoryRuntime
  markSessionDirty = runtimeMarkSessionDirty

  const settingsView = installHostSettings({
    document,
    settingsRoot,
    settingsWrites,
    runStorage,
    storageContext,
    audio,
    inputApi,
    getPlayerSettingsWrites: () => playerSettingsWrites,
    setPlayerSettingsWrites: (writes) => { playerSettingsWrites = writes },
    renderOnboarding: () => renderHostOnboarding(onboarding),
    getPauseMenu: () => pauseMenu,
  })

  const pauseMenu = installPlayerPauseMenu({
    deferToFrameBoundary,
    document,
    window,
    parent: pauseRoot,
    canvas,
    gameShell,
    settingsView,
    getPlayerSettings: () => playerSettingsWrites.applied,
    getPaused: () => paused,
    setPaused: (next) => setHostPaused(next, (value) => { paused = value }, music),
    isBrewingOpen: () => brewingOpen,
    closeBrewing: () => setBrewingOpen(false),
    isTradeOpen: () => tradeOpen,
    closeTrade: () => setTradeOpen(false),
    isInventoryOpen: () => inventoryOpen,
    closeInventory: () => setInventoryOpen(false),
    resetPrimaryAttackGesture,
    resetBowUse,
    renderCrosshair: () => renderCrosshair(),
    syncTouchControls,
    requestFlush,
    drainSettingsWrites: () => drainSettingsWrites(settingsWrites),
    canPause: () => !playerIsDead(),
    clearGameplayInput: () => clearHostPauseInput(
      inputApi,
      hostGamepad,
      mutableState(() => nativeInputQueue, (value) => { nativeInputQueue = value }),
      mutableState(() => touchLookState, (value) => { touchLookState = value }),
    ),
    onFailure: (failure) => console.error('[mc-compose] pause menu failed', failure),
  })
  if (adapters.playerSettingsLoadFailure !== undefined) {
    reportPlayerSettingsLoadFailure(settingsView, pauseMenu, adapters.playerSettingsLoadFailure)
  }

  // -------------------------------------------------------------------------
  // 5. QA surface
  // -------------------------------------------------------------------------

  const playerSessionRuntime = createPlayerSessionRuntime({
    getCurrentDimension: () => currentChunkContext.dimension,
    getLocalEntities: () => Effect.runSync(world.entities.snapshot).entities,
    getAuthoritativeEntities: () => [...multiplayerEntities.entries()],
    getProjectileEntities: () => projectileRenderDescriptors(projectileRuntimeState, currentChunkContext.dimension),
    getEyeOfEnderEntities: () => eyeOfEnderRenderDescriptors(eyeOfEnderRuntimeState, currentChunkContext.dimension),
    getWitherEntities: () => witherRenderDescriptors(witherRuntimeState, currentChunkContext.dimension),
    getRemotePlayers: () => [...(multiplayer?.players.entries() ?? [])],
    getVillagerResidents: () => [...villagerResidents.values()],
    isCurrentChunkLoaded: (position) => isHostChunkLoaded(currentChunkContext, position),
    getEndDragonPhase: () => endDragonSnapshot().phase,
    getEndDragonPosition: endDragonPosition,
    getVehicles: vehicleList,
    syncEntities: (entities) => worldRenderer.syncEntities(entities),
  })
  const { syncRenderedEntities, nearestVillagerForTrade } = playerSessionRuntime

  let stopBrowserPreview: (() => Promise<void>) | undefined
  const qaTeardown = createHostQaTeardown()
  const qaInstalled = installPlayerQaSurface({
    render: {
      weather,
      getLightingSnapshot: () => currentChunkContext.lightingSnapshot(),
    },
    makeQaBridge: (namespaces) => createHostQaBridge(game.modules, namespaces),
    gameplay: {
      commit: gameplayCommit,
      targetingEntitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      brewingService: gameplayBrewingService,
      world,
      worldRenderer,
      gameplayState,
      simState,
      playerApi,
      currentChunkStore,
      weather,
      vehicleService,
      saveCoordinator,
      multiplayer,
      customNames,
      enchantedItems,
      villagerResidents,
      endPortalFrames,
      portalStates,
      leverStates,
      poweredRails,
      redstoneLampTransitionLog,
      pressurePlateOccupancy,
      pendingItemUses,
      pendingBlockUses,
      observedMobDrops,
      inventoryInteraction,
      redstoneRuntime,
      sessionMetadata,
      isCreativeMode,
      portalLandingSearchBlocks: PORTAL_LANDING_SEARCH_BLOCKS,
      canvas,
      respawnPlayer,
      resetSimState,
      alignActiveDimension,
      markSessionDirty,
      renderPlayerUi,
      applyPlayerDamage,
      streamAround,
      getOrCreateDimensionChunkContext,
      materializePortal,
      registerPortal,
      syncPortalCandidatesFor,
      portalKeyOf,
      leverKeyOf,
      endPortalFrameKey,
      replaceVehicle,
      playerIsDead,
      targetedBlock,
      presentWeather,
      environmentalContactCellsForPose,
      endDragonSnapshot,
      endDragonPosition,
      vehicleList,
      nearestVillagerForTrade,
      survivalHunger: gameplayState.survivalHunger,
      setTradeOpen,
      setBrewingOpen,
      setInventoryOpen,
      setFishingResult,
      deleteItemMetadata,
      getActiveSeed: () => activeSeed,
      getCurrentChunkContext: () => currentChunkContext,
      getSelectedHotbarIndex: () => selectedHotbarIndex,
      setSelectedHotbarIndex: (index) => { selectedHotbarIndex = index },
      setInventoryFocus: (focus) => { inventoryFocus = focus },
      getNextBlockUseRequestId: () => nextBlockUseRequestId,
      setNextBlockUseRequestId: (id) => { nextBlockUseRequestId = id },
      getNextItemUseRequestId: () => nextItemUseRequestId,
      setNextItemUseRequestId: (id) => { nextItemUseRequestId = id },
      getLastObservedItemUse: () => lastObservedItemUse,
      setLastObservedItemUse: (result) => { lastObservedItemUse = result },
      setRedstoneDirty: (dirty) => { redstoneDirty = dirty },
      setFishingSession: (session) => { fishingSession = session },
      setFishingWater: (water) => { fishingWater = water },
      getSwimmingState: () => swimmingState,
      setSwimmingState: (state) => { swimmingState = state },
      setNextEyeOfEnderBreaks: (breaks) => { nextEyeOfEnderBreaks = breaks },
      setEnchantmentSeed: (seed) => { enchantmentSeed = seed },
      getEndPortalComplete: () => endPortalComplete,
      setEndPortalComplete: (complete) => { endPortalComplete = complete },
      getExitPortalMaterialized: () => exitPortalMaterialized,
      getDragonEggRewarded: () => dragonEggRewarded,
      getProjectileRuntimeState: () => projectileRuntimeState,
      getEyeOfEnderRuntimeState: () => eyeOfEnderRuntimeState,
      getWitherRuntimeState: () => witherRuntimeState,
      getEnvironmentalContactDamageState: () => environmentalContactDamageState,
      getSimulationElapsedSecs: () => simulationElapsedSecs,
      getInventoryOpen: () => inventoryOpen,
      getInventoryMode: () => inventoryMode,
      getTradeOpen: () => tradeOpen,
      getActiveVillagerId: () => activeVillagerId,
      getTradeStatus: () => tradeStatus,
      getChestStatus: () => chestStatus,
      getActiveChestId: () => activeChestId,
      getChestFocus: () => chestFocus,
      getChestSelected: () => chestSelected,
      getMultiplayerHandshakeComplete: () => multiplayerHandshakeComplete,
    },
    persistence: {
      requestFlush,
    },
    audio: {
      audio,
      audioBackend: adapters.audioBackend,
      browserClock,
    },
    lifecycle: {
      registerQaTeardown: qaTeardown.register,
      getStopBrowserPreview: () => stopBrowserPreview,
      atFrameBoundary: (run) => Effect.runPromise(
        frameBoundary.atFrameBoundary(Effect.try({ try: run, catch: (error) => error })),
      ),
      atFrameBoundaryEffect: (work) => frameBoundary.atFrameBoundary(work),
    },
  }, failBoot)
  if (!qaInstalled) return

  const { disposeMultiplayer, disposeRuntime } = installPlayerLifecycle({
    document,
    window,
    autosaveIntervalMs: AUTOSAVE_INTERVAL_MS,
    requestBackgroundFlush,
    resetTouchInput,
    getStopBrowserPreview: () => stopBrowserPreview,
    hasMultiplayer: () => multiplayer !== undefined,
    leaveMultiplayer: () => leaveHostMultiplayer(multiplayer),
    pauseMenu,
    settingsView,
    endAudio,
    weatherAudio,
    clearPendingThunder: adapters.clearPendingThunder,
    removeNativeMouseDown: () => window.removeEventListener('mousedown', handleNativeMouseDown, true),
    disposeQaSurface: qaTeardown.dispose,
    disposeWorldRenderer: () => { Effect.runSync(worldRenderer.dispose) },
    disposeAtlasTexture: () => { atlasTexture.dispose() },
    closeAudio: () => closeHostAudio(music, audio),
    registerHotDispose: (callback) => {
      const hot = (import.meta as ImportMeta & {
        readonly hot?: { readonly dispose: (handler: () => void) => void }
      }).hot
      hot?.dispose(callback)
    },
  })

  // -------------------------------------------------------------------------
  // 6. The frame
  // -------------------------------------------------------------------------

  // The tick body's `runFrame` runs the tick stages only; `runFrameStages`
  // runs the presentation stages once per render frame.
  const { runFrame, readNow } = createPlayerFramePreparation({
    makeRunFrame: () => runHostStages(tickStages),
    readNow: () => Effect.runSync(browserClock.monotonicSecs),
  })

  const runFrameStages = runHostStages(frameStages)
  const fixedStep = Effect.runSync(makeFixedStepFrameLoop())
  let previousSecs: MonotonicTimeSecs | undefined
  let previousFrameSecs: MonotonicTimeSecs | undefined
  let framesTotal = 0
  // Fixed ticks run this session. Dropped items record the tick from which
  // they can be picked up (`eligibleFromFrame`, named before the split).
  let ticksTotal = 0
  let renderedCaptionSignature: string | undefined

  document.body.setAttribute('data-mc-compose-boot', 'running')

  const tick = (() => {
    const h5aTickContext: H5aTickContext = {
      firstFrameSecs: FIRST_FRAME_SECS,
      // Every tick advances the simulation by exactly one 20 Hz tick.
      clampDelta: () => FIXED_TICK_SECS,
      inputApi,
      state: {
        touchLookState: mutableState(() => touchLookState, (value) => { touchLookState = value }),
        previousSecs: mutableState(() => previousSecs, (value) => { previousSecs = value }),
        simulationElapsedSecs: mutableState(() => simulationElapsedSecs, (value) => { simulationElapsedSecs = value }),
        redstoneDirty: mutableState(() => redstoneDirty, (value) => { redstoneDirty = value }),
        inventoryOpen: mutableState(() => inventoryOpen, (value) => { inventoryOpen = value }),
        tradeOpen: mutableState(() => tradeOpen, (value) => { tradeOpen = value }),
        brewingOpen: mutableState(() => brewingOpen, (value) => { brewingOpen = value }),
        selectedHotbarIndex: mutableState(() => selectedHotbarIndex, (value) => { selectedHotbarIndex = value }),
        vehicleControls: mutableState(() => vehicleControls, (value) => { vehicleControls = value }),
        nativeInputQueue: mutableState(() => nativeInputQueue, (value) => { nativeInputQueue = value }),
        swimmingState: mutableState(() => swimmingState, (value) => { swimmingState = value }),
        fishingSession: mutableState(() => fishingSession, (value) => { fishingSession = value }),
        fishingWater: mutableState(() => fishingWater, (value) => { fishingWater = value }),
        multiplayerHandshakeComplete: mutableState(() => multiplayerHandshakeComplete, (value) => { multiplayerHandshakeComplete = value }),
        multiplayerClosed: mutableState(() => multiplayerClosed, (value) => { multiplayerClosed = value }),
        lastPlayerMoveSent: mutableState(() => lastPlayerMoveSent, (value) => { lastPlayerMoveSent = value }),
        lastPlayerMoveSentAt: mutableState(() => lastPlayerMoveSentAt, (value) => { lastPlayerMoveSentAt = value }),
        nextItemUseRequestId: mutableState(() => nextItemUseRequestId, (value) => { nextItemUseRequestId = value }),
      },
      touchLook: { consume: consumeTouchLook },
      handlePauseRequest: pauseMenu.handleEscape,
      renderCrosshair,
      pointerLock: {
        isLockedToCanvas: () => document.pointerLockElement === canvas,
        exit: () => document.exitPointerLock(),
      },
      paused: () => paused,
      observerPulses,
      multiplayer,
      syncRedstoneSnapshot: () => syncRedstoneSnapshot(currentChunkContext),
      currentChunkContext: () => currentChunkContext,
      world,
      entityManager: ownerBacked.entityManager,
      isCreativeMode,
      survivalHunger: gameplayState.survivalHunger,
      playerIsDead,
      handleLocalPlayerDeath,
      markSessionDirty,
      syncTouchControls,
      setInventoryOpen,
      setBrewingOpen,
      canvas,
      bowInteractionLocked,
      selectedHotbarAfterInput,
      wrapHotbarSelection,
      sendInventorySelection,
      resetPrimaryAttackGesture,
      sendVitalsCommand,
      consumeNativeInput,
      playerSettings: () => playerSettingsWrites.applied,
      lookSensitivity: LOOK_SENSITIVITY,
      playerApi,
      simState,
      currentChunkStore,
      blockPosition: (x, y, z) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
      eyeLevelOffset: EYE_LEVEL_OFFSET,
      blockTypeOfId,
      mountedVehicleId: () => mountedVehicleId,
      vehicleById,
      advanceSwimming: advancePlayerSwimmingRuntime,
      presentSwimmingState,
      simPhysicsConfig,
      sprintSpeedMPerSec: SPRINT_SPEED_M_PER_S,
      getPlayerMovementSpeedMultiplier,
      gameplayState,
      time,
      targeting: {
        coordinator: hostWorldWrite.coordinator,
        playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
        entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      },
      weather,
      syncPortalCandidateSnapshots,
      setFishingResult,
      getOrCreateDimensionChunkContext,
      advanceFishing,
      cancelFishing,
      multiplayerStatus,
      pumpPlayerDamage,
      furnaceStates,
      deferredFurnaceAdvanceSecs,
      pendingFurnaceAdvances,
      requestFurnaceAdvance,
      drainMultiplayerInbound,
      drainCraftingInbound,
      drainBrewingInbound,
      drainAnvilInbound,
      drainEnchantingInbound,
      drainPlayerDamageInbound,
      runFrame,
      drainChunkRenderFaults: () => drainChunkRenderFaults([...dimensionContexts.values()]),
      applyPlayerDamage,
      failBoot,
      droppedItemLifetime,
      droppedItemMetadata,
      droppedItemMetadataKey,
      isDroppedItemBehaviour,
    }
    const h5bTickContext: H5bPostFrameContext = {
      h5a: { ...h5aTickContext, droppedItemMetadata },
      state: {
        blockBreakCounters: mutableState(() => blockBreakCounters, (value) => { blockBreakCounters = value }),
        environmentalContactDamageState: mutableState(
          () => environmentalContactDamageState,
          (value) => { environmentalContactDamageState = value },
        ),
        witherRuntimeState: mutableState(() => witherRuntimeState, (value) => { witherRuntimeState = value }),
        projectileRuntimeState: mutableState(() => projectileRuntimeState, (value) => { projectileRuntimeState = value }),
        eyeOfEnderRuntimeState: mutableState(() => eyeOfEnderRuntimeState, (value) => { eyeOfEnderRuntimeState = value }),
        bowUseState: mutableState(() => bowUseState, (value) => { bowUseState = value }),
        footstepRuntimeState: mutableState(() => footstepRuntimeState, (value) => { footstepRuntimeState = value }),
        nextWitherCommand: mutableState(() => nextWitherCommand, (value) => { nextWitherCommand = value }),
        nextEnderDragonCommand: mutableState(() => nextEnderDragonCommand, (value) => { nextEnderDragonCommand = value }),
        nextMeleeAttackRequestId: mutableState(() => nextMeleeAttackRequestId, (value) => { nextMeleeAttackRequestId = value }),
        miningProgress: mutableState(() => miningProgress, (value) => { miningProgress = value }),
        primaryAttackGestureConsumed: mutableState(
          () => primaryAttackGestureConsumed,
          (value) => { primaryAttackGestureConsumed = value },
        ),
        activeChestId: mutableState(() => activeChestId, (value) => { activeChestId = value }),
        activeFurnaceKey: mutableState(() => activeFurnaceKey, (value) => { activeFurnaceKey = value }),
        tradeStatus: mutableState(() => tradeStatus, (value) => { tradeStatus = value }),
      },
      inventoryMode: () => inventoryMode,
      activeVillagerId: () => activeVillagerId,
      sendVitalsCommand,
      multiplayerEntities,
      dimensionContexts,
      pendingBlockBreakConfirmations,
      pendingMiningToolDamage,
      customNames,
      enchantedItems,
      containerMetadataKey,
      deleteContainerMetadata,
      containerIdAt,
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
      applyPortalTravels,
      applyPlayerDamage,
      alignActiveDimension,
      resetSimState,
      resolveFallDamage,
      isStandingOnCell,
      pressurePlateOccupancy,
      environmentalContactsForPose,
      isGameplayBlockSolid,
      applyWorldExplosion,
      resetBowUse,
      projectileHud,
      projectedInventoryEnchantedItem,
      durabilityWearWithEnchantments,
      witherRevision: () => witherRevision,
      enderDragonRevision: () => enderDragonRevision,
      endDragonPosition,
      inventoryMeleeDamage,
      requestIdFor,
      canFireBow,
      bowCharge,
      bowDamage,
      bowDamageWithEnchantments,
      advanceFootstepRuntime,
      audio,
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
      pendingItemUses: {
        set: (requestId, pending) => { pendingItemUses.set(requestId, pending) },
      },
      spawnDroppedItems,
    }
    const h5cTickContext: H5cTickContext = {
      h5a: h5aTickContext,
      h5b: h5bTickContext,
      state: {
        framesTotal: mutableState(() => framesTotal, (value) => { framesTotal = value }),
        renderedCaptionSignature: mutableState(
          () => renderedCaptionSignature,
          (value) => { renderedCaptionSignature = value },
        ),
        nextFishingRoll: mutableState(() => nextFishingRoll, (value) => { nextFishingRoll = value }),
        mountedVehicleId: mutableState(() => mountedVehicleId, (value) => { mountedVehicleId = value }),
        activeBrewingStandAt: mutableState(() => activeBrewingStandAt, (value) => { activeBrewingStandAt = value }),
        brewingStatus: mutableState(() => brewingStatus, (value) => { brewingStatus = value }),
        sleepRuntimeState: mutableState(() => sleepRuntimeState, (value) => { sleepRuntimeState = value }),
        respawnLocation: mutableState(() => respawnLocation, (value) => { respawnLocation = value }),
        networkSleepState: mutableState(() => networkSleepState, (value) => { networkSleepState = value }),
        nextSleepRequest: mutableState(() => nextSleepRequest, (value) => { nextSleepRequest = value }),
        appliedNightSkipRevision: mutableState(
          () => appliedNightSkipRevision,
          (value) => { appliedNightSkipRevision = value },
        ),
        multiplayerRejection: mutableState(() => multiplayerRejection, (value) => { multiplayerRejection = value }),
        nextBlockUseRequestId: mutableState(() => nextBlockUseRequestId, (value) => { nextBlockUseRequestId = value }),
        nextBlockPlacementRequestId: mutableState(
          () => nextBlockPlacementRequestId,
          (value) => { nextBlockPlacementRequestId = value },
        ),
        placementsRequested: mutableState(() => placementsRequested, (value) => { placementsRequested = value }),
        dragonEggRewarded: mutableState(() => dragonEggRewarded, (value) => { dragonEggRewarded = value }),
        exitPortalMaterialized: mutableState(() => exitPortalMaterialized, (value) => { exitPortalMaterialized = value }),
        nextMobDropId: mutableState(() => nextMobDropId, (value) => { nextMobDropId = value }),
        lastObservedItemUse: mutableState(() => lastObservedItemUse, (value) => { lastObservedItemUse = value }),
      },
      services: {
        nearestVillagerForTrade,
        setTradeOpen,
        setInventoryOpen,
        targetedBlock,
        fishingEnvironmentAt,
        networkFishingPhase: () => networkFishingState.phase,
        playerSettings: () => playerSettingsWrites.applied,
        vehicleService,
        vehicleList,
        localVehicleOccupant,
        replaceVehicle,
        multiplayerClient: {
          sendVitalsCommand,
          sendPortalUseCommand,
          sendToggleLeverCommand,
          sendEntityCommand,
          sendFacilityCommand,
        },
        endPortalComplete: () => endPortalComplete,
        useEndFeature,
        renderBrewingUi,
        brewingService: gameplayBrewingService,
        time,
        weather,
        redstoneContainerRuntime: {
          syncRedstoneSnapshot,
          containerIdForStorageBlock,
          applyHopperTransfer,
          applyDispenserTrigger,
          applyDropperTrigger,
          applyPoweredPistonTransition,
        },
        redstoneRuntime,
        leverKeyOf,
        asBlockPosition,
        streamAround,
        presentWeather,
        presentWeatherRuntime,
        syncRenderedEntities,
        registerPortal,
        requiredSleepRatio,
        sleepHud,
        endDragonSnapshot,
        adapters: { ...adapters, placementAudio },
        uiFrameState,
        fpsValue,
        captionsParent,
        observedMobDrops,
        pendingItemUses,
        pendingBlockUses,
        pendingBlockPlacements,
        pendingWitherSummonChecks,
        leverStates,
        comparatorModes,
        poweredRails,
        redstoneLampTransitionLog,
        worldWrite: hostWorldWrite.port,
        isGameplayUseItemType,
        isGameplayHoeItem,
        isGameplayIgnitionItem,
        isPlaceableGameplayItem,
      },
    }

    // The browser preview runs this Effect once per animation frame and awaits
    // it before starting another, so the coordinator commits of one frame
    // complete before the next frame starts. A typed failure reaches the
    // preview's frame-failure path, which stops the loop.
    //
    // The frame holds the frame lock throughout and first runs the writes queued
    // since the previous frame (see `frameBoundary`). It reads the input service
    // once (F2), turns the view once (F3), runs zero to ten fixed 20 Hz ticks
    // (F4), presents once (F5), updates music (F6) and ends that one reading (F7).
    return runHostSessionFrame({
      frameBoundary,
      readNow,
      renderLoading,
      renderSaveIndicator: (nowSecs) => saveIndicator.render(saveStatusMessage(saveIndicatorStatus, nowSecs)),
      pollGamepad: hostGamepad.poll,
      input: inputApi,
      fixedStep,
      previousFrameSecs: mutableState(() => previousFrameSecs, (value) => { previousFrameSecs = value }),
      ticksTotal: mutableState(() => ticksTotal, (value) => { ticksTotal = value }),
      firstFrameSecs: FIRST_FRAME_SECS,
      clampDelta,
      markSessionDirty,
      paused: () => paused,
      h5a: h5aTickContext,
      h5b: h5bTickContext,
      h5c: h5cTickContext,
      runFrameStages,
      drainChunkRenderFaults: () => drainChunkRenderFaults([...dimensionContexts.values()]),
      updateDebugOverlay: debugOverlay.update,
      failBoot,
      music: {
        music,
        playerApi,
        time,
        isUnderwater: () => swimmingState.fullySubmerged,
        isCreativeMode,
        isMusicEnabled: () => playerSettingsWrites.applied.audioEnabled,
      },
    })
  })()

  stopBrowserPreview = await startHostPreview({
    container: gameShell,
    canvas,
    frameBoundary,
    inbound: multiplayerInboundStage,
    outbound: multiplayerOutboundStage,
    drainMultiplayerInbound,
    drainCraftingInbound,
    drainBrewingInbound,
    drainAnvilInbound,
    drainEnchantingInbound,
    drainPlayerDamageInbound,
    syncRenderedEntities,
    enqueueMultiplayerPlayerMove,
    failBoot,
    stopPreview: () => { void stopBrowserPreview?.() },
    bootOwnsGameplayScope: mutableState(() => bootOwnsGameplayScope, (value) => { bootOwnsGameplayScope = value }),
    gameplayScope,
    disposeScreenshots: screenshots.dispose,
    disposeDebugOverlay,
    disposeQaSurface: qaTeardown.dispose,
    tick,
    requestBackgroundFlush,
    disposeMultiplayer,
    disposeRuntime,
  })
  bootOwnsGameplayScope = false
  } finally {
    if (bootOwnsGameplayScope) await Effect.runPromise(Scope.close(gameplayScope, Exit.void))
  }
}

const boot = (): Promise<void> => {
  const route = readSessionRoute(window.location.search)
  if (route === undefined) return bootTitle((import.meta as ImportMeta & {
    readonly hot?: { readonly dispose: (handler: () => void) => void }
  }).hot)
  return bootGame(route)
}

boot().catch((error: unknown) => {
  if (error instanceof RequestedSessionNotFoundError) {
    window.location.replace('/?loadError=missing-session')
    return
  }
  failBoot('boot threw', error)
})
