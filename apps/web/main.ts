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
import { Cause, Context, Effect, Exit, Layer, Option, Ref, Result, Schema, Scope } from 'effect'
import { QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import {
  BlockAxis,
  BlockId,
  blockPosition,
  blockPositionKeyOf,
  blockPositionOfPosition,
  blockTypeOfId,
  EnchantmentLevel,
  KeyCode,
  type Position as Vec3,
  QaOperationNameSchema,
} from '@nerima-games/mc-kernel'
import {
  containerIdAt,
  emptyPlayerStorage,
  makeBrewingService,
  makeMapService,
  WorldCommitCoordinator,
  DomainEventBus,
  DomainEventBusLayer,
  EventSubscriberCapacitySchema,
  makeSimFrameState,
  makeStatisticsService,
  cropLocationKey,
  CropSnapshotSchema,
  type ItemStack,
} from '@nerima-games/mc-sim'
import { MUSIC_CREDITS_URL } from './music-assets'
import {
  CAMERA_FOV_DEGREES,
  InputService,
  wrapHotbarSelection,
  type HeldToolViewEncoded,
} from '@nerima-games/mc-render'
import { makeHostRedstoneContainerRuntime } from './redstone-container-runtime'
import { makeFireDispenser } from './redstone-dispense'
import {
  activeDimensionChunkSync,
  drainChunkRenderFaults,
  enqueueInitialMeshes,
  makeChunkStreaming,
} from './chunk-streaming'
import {
  advancePlayerSwimmingRuntime,
  createHostSwimmingState,
} from './player-swimming-runtime'
import {
  createSaveIndicator,
  createHeldToolScreenView,
  createDeathMarkerView,
  createGoalTrackerView,
  heldToolHidesHud,
  makeUiFrameState,
  applyUiLanguage,
  createNotSavingBadge,
  keyDisplayName,
  ScreenIndexSchema,
  ScreenNumberSchema,
  type CrosshairFeedback,
} from '@nerima-games/mx-ui'
import {
  advanceFishing,
  cancelFishing,
  drainEndPortalTravels,
  drainDroppedItemMergeEvents,
  EYE_LEVEL_OFFSET,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_MAPS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  getPlayerMovementSpeedMultiplier,
  enchantmentLevel,
  getHeldToolView,
  miningProgressFraction,
  getSpyglassUse,
  setUseHeld,
  INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE,
  INITIAL_SUFFOCATION_DAMAGE_STATE,
  INITIAL_VOID_DAMAGE_STATE,
  makeGameplayFrameStateForOwner,
  isDroppedItemBehaviour,
  requestFurnaceAdvance,
  spawnDroppedItems,
  restoreStatusEffects,
  ValidatedStatusEffectStateSchema,
  snapshotStatusEffects,
  type IgnitionItemType,
  type HoeItemType,
  type MobDropEvent,
  GOAL_CATALOG,
  getGoalProgressView,
  settleNetherPortals,
} from '@nerima-games/mx-gameplay'
import {
  WorldId,
  type AuthoritativeEntityState,
} from '@nerima-games/mx-multiplayer'
import { createHostWorldVisit } from './entrypoints/host-world-visit'
import type { TitleMenu } from './title-menu'
import { createHostHotDispose, createHostLoading, markHostRunning, requireCanvas, requireElement, initializeHostSessionControls, retainFailedVisit, startHostSessionDisplay, type HostGameSession } from './entrypoints/host-boot'
import { startHost } from './session-shell'
import { isGameplayHoeItem, isGameplayIgnitionItem, isGameplayUseItemType, isPlaceableGameplayItem, type GameplayItemType } from './entrypoints/host-items'
import { clampDelta, FIRST_FRAME_SECS, JUMP_SPEED_M_PER_S, PLAYER_STEP_HEIGHT_M, SPRINT_SPEED_M_PER_S, WALK_SPEED_M_PER_S } from './entrypoints/host-tuning'
import { bindPlayerListKey, createHostNetOverlay, probeMultiplayerServer } from './entrypoints/host-net-overlay'
import { createHostSessionOverlays, type SessionModal } from './entrypoints/host-session-overlays'
import { createCreativeInventoryActions } from './creative-inventory-actions'
import { createHostCrosshairContext, createHostScreenViews, renderHostHud, restoreHostVitalsAtExperience } from './entrypoints/host-hud'
import { applyDisplaySettings, resolveMotion } from './settings-view'
import { observeHostTerrain } from './entrypoints/host-qa-terrain'
import { joinHostForWorldSeed, connectHostMultiplayer, leaveHostMultiplayer } from './entrypoints/host-multiplayer'
import { createHostCaptureFreeze } from './entrypoints/host-capture-freeze'
import { createHostQaBridge, createHostQaFrameBoundary, createHostQaTeardown } from './entrypoints/host-qa'
import { deathMarkerFor, followDeathDropMerges, type DeathSite } from './death-marker'
import { goalPanelModel } from './goal-panel'
import { hostHudPresentation } from './hud-presentation'
import { secondsUntilHostileSpawns } from './spawn-window'
import { readVisibleText } from './visible-text'
import { createPointerStateController } from './pointer-state'
import { createContainerMachineStatus } from './container-machine-status'
import { createScreensFlushHold, createScreensLoadingHold, makeScreensDebugNamespaces } from './qa-screens-debug'
import { composeQaBridge, installQaDispatch, makeQaNamespaces, type QaDispatchTransport } from './qa-surface'
import { makeDebugNamespaces } from './qa-debug'
import { automaticSaveOf, makePerfDebugNamespace, makePerfNamespace } from './qa-perf'
import { makeRedstoneNamespace } from './qa-redstone'
import { makeHitFeedbackNamespace } from './qa-hit-feedback'
import { createT1History } from './qa-t1-history'
import { clearHostPauseInput, setHostPaused } from './entrypoints/host-pause'
import { createPlayerSlotStack, createPlayerStorageUpdate } from './entrypoints/host-player-storage'
import { createHostSaveIndicator, reportHostPersistenceFailure } from './entrypoints/host-save-indicator'
import { createHostAchievements } from './entrypoints/host-achievements'
import { createHostLevelUps } from './entrypoints/host-level-ups'
import { createHostNotifications, markRejoin, takeRejoinMark } from './entrypoints/host-notifications'
import { installHostOnboarding, renderHostOnboarding } from './entrypoints/host-onboarding'
import { installHostOnboardingGuide } from './entrypoints/host-onboarding-guide'
import { createHostStartup } from './entrypoints/host-startup-errors'
import { createHostQuit } from './entrypoints/host-quit'
import { makeEnchantCueAtPlayer } from './audio-runtime'
import type { HostStorage } from './host-storage'
import { createHostRespawn, respawnFeetPosition } from './entrypoints/host-respawn'
import { createHostFishingState } from './entrypoints/host-fishing'
import { clearHostHeldInput, createHostMouseDown, createHostInputState, createHostTouchControls, installHostTouchLook, resetHostPrimaryAttack } from './entrypoints/host-input'
import { alignHostDimension, createActiveChunkStore, createDimensionChunkContextResolver, createHostLevelOfDetail, createInitialHostDimension, decodeHostDimensionIds, incrementHostChunkCount, isHostChunkLoaded, readHostBlockAt, streamInitialHostChunks } from './entrypoints/host-dimension'
import { createHostDirtyMarker, createHostFishingSnapshot, createHostSaveState, createHostSessionSave, clearOnSaveStateChange, createHostWorldExport, createWorldExportNotice } from './entrypoints/host-save-snapshot'
import { createHostBlockWriter, initializeHostOwners, initializeHostWorld, restoreHostEndCrystals, restoreHostInitialWorld, restoreHostWorldServices } from './entrypoints/host-world'
import { makeBrewingStands } from './brewing-stands'
import { createHostDifficulty } from './entrypoints/host-difficulty'
import { initializeBonusChest } from './bonus-chest'
import { makeStructureChunkLoader } from './structure-markers'
import { makeMapSurface, mapColorForBlock } from './map-surface'
import { hostHeldSlotIndex } from './held-tool-inventory'
import { heldToolPresentation } from './held-tool-presentation'
import { advanceHeldUse, type HeldUse } from './held-use'
import { interactionTargetOf, type InteractionView } from './interaction-view'
import { createHostScopeOwner, startHostPreview } from './entrypoints/host-preview'
import { createFirstView, prepareInitialMeshes } from './entrypoints/host-first-view'
import { makeGpuFrameTimer, makeStageTimings } from './entrypoints/host-frame-metrics'
import { composeHostStages, createHostFrameBoundary, createHostFrameState, reportHostComposition, runHostSessionFrame, runHostStages } from './entrypoints/host-frame'
import { createHostNetworkVehicles, portalUseOnFoot } from './entrypoints/host-network-vehicles'
import { createHostVehicleState, createHostVehicles } from './entrypoints/host-vehicles'
import { createHostPhysics, resetHostSimState } from './entrypoints/host-physics'
import { createHostEnvironmentalContacts } from './entrypoints/host-environmental-contacts'
import { initializeHostMusic, installHostAudioListener } from './entrypoints/host-audio'
import {
  configureHostWorldCanvas,
  createHostDebugOverlay,
  createHostWeatherPresentation,
  downloadBlob,
  installHostHudToggle,
  installHostScreenshots,
  makeScreenshotDrawPort,
  MAX_CHUNK_UPDATES_PER_FRAME,
} from './entrypoints/host-render'
import {
  createFurnaceStates,
  finishHostFurnaceBreak,
  createHostVillagerResidents,
  createHostWorkstations,
  createHostDialogState,
  createHostDialogPredicates,
  createHostWorkstationSnapshots,
  createHostInventoryInteractionState,
  createHostStorageFocusState,
  furnaceKeyOf,
  hostActiveFurnaceState,
  removeHostInventoryAt,
  restoreHostWorkstations,
  updateHostFurnaceState,
} from './entrypoints/host-workstations'
import { asBlockPosition, createHostRedstoneState, leverKeyOf } from './entrypoints/host-redstone'
import { countHostBookshelves } from './enchanting-bookshelves'
import { END_PORTAL_BLOCK } from '@nerima-games/mc-worldgen'
import { observeSignalLevel } from '@nerima-games/mx-redstone'
import { countFramesInRoom, debugTarget, type DebugTargetObservation } from './entrypoints/host-debug-target'
import { projectEnchantedItem } from './enchanted-item-state'
import { createHostDragonState, createHostEndPortalState, createHostGameEvents, createHostWitherState, createPortalStates, endPortalFrameKey, isHostBowInteractionLocked, portalKeyOf, queueHostPlayerDamage, resetHostBowUse, resolveHostExplosionEffects, snapshotHostEndState, type QueuedPlayerDamage } from './entrypoints/host-game-events'
import {
  IDLE_BOW_USE,
  type BowUseState,
} from './bow-use'
import { droppedItemMetadataFromBehaviour } from './dropped-item-metadata'
import { createItemMetadataStore } from './item-metadata-store'
import {
  createHostProjectileState,
  projectileRenderDescriptors,
  launchRuntimeProjectile,
} from './projectile-runtime'
import { endCrystalRenderDescriptors, standingEndCrystals } from './end-crystals'
import { experienceOrbRenderDescriptors, INITIAL_MOB_DEATH_MEMORY } from './experience-orbs'
import { litTntRenderDescriptors } from './lit-tnt'
import { mobProjectileRenderDescriptors } from './mob-projectiles'
import { makeHostGameplayCommit } from './entrypoints/host-gameplay-commit'
import {
  eyeOfEnderRenderDescriptors,
  createHostEyeOfEnderState,
} from './eye-of-ender-runtime'
import {
  initialSleepClientState,
  type SleepClientState,
  snapshotWitherRuntime,
  witherRenderDescriptors,
} from '@nerima-games/mc-server/shared'
import { browserClock, screensClock } from './clock'
import {
  createMultiplayerClient,
  makeMultiplayerChatCommand,
  type MultiplayerClientContext,
} from './multiplayer-client'
import {
  EMPTY_BLOCK_BREAK_COUNTERS,
  type BlockBreakCounters,
} from './mining-completion'
import {
  consumeNativeInput,
} from './native-input-queue'
import { selectedHotbarAfterInput } from './player-experience'
import { createDroppedItemLifetimeTracker } from './dropped-item-lifetime'
import { deathScreenFields, type DeathDetail, type DeathSummary } from './death-summary'
import { snapshotOwnedSessionState } from './session-save-coordinator'
import {
  initialFootstepRuntimeState,
} from './footstep-runtime'
import {
  createHostSleepState,
} from './sleep-runtime'
import { initialPlayerSettingsWrites } from './settings'
import {
  drainSettingsWrites,
  installHostSettings,
  reportHostBootNotices,
  retrySettingsWrites,
} from './entrypoints/host-settings'
import { browserGamepadSource, makeHostGamepadInput } from './gamepad-input'
import {
  consumeTouchLook,
} from './touch-input'
import {
  type SessionState,
} from './session-persistence'
import {
  keepMultiplayerQuery,
  sessionHref,
  type SessionRoute,
} from './session-navigation'
import {
  makePlatformAdapters,
} from './platform-adapters'
import type { HeldWorldLock } from './world-lock'
import { createHostPerspective } from './perspective-camera'
import { createViewBobbing } from './view-bobbing'
import { createHostHeldItemUse } from './tick/held-item-use'
import { startEating } from './tick/eating'
import { cellSolidity } from './tick/basic-controls'
import { createHostPickBlock } from './tick/pick-block'
import { makeHostServiceContext } from './host-modules'
import { makeHostGameplayBlockStateWorld } from './gameplay-block-state-world'
import {
  handleLocalPlayerDeath as handleLocalPlayerDeathUi,
  installPlayerPauseMenu,
  createCrosshairRenderer,
} from './player-ui-h4a'
import { createPlayerUiRuntime } from './player-ui-runtime'
import {
  createPlayerFramePreparation,
  createPlayerSessionRuntime,
  installPlayerLifecycle,
  installPlayerQaSurface,
} from './player-session-runtime'
import { FIXED_TICK_SECS, makeFixedStepFrameLoop } from './tick/fixed-step-frame'
import { createHitFeedback } from './tick/hit-feedback'
import { createCrosshairFeedbackRuntime, miningFeedbackOf } from './crosshair-feedback-runtime'
import { mutableState } from './mutable-state'
import { createH5aOwnedState, createH5bOwnedState, createH5cOwnedState, h5bCombatOperations, h5bMiningAndInventoryOperations } from './entrypoints/host-tick-wiring'
import type { H5aTickContext } from './tick/h5a-context'
import type { H5bPostFrameContext } from './tick/h5b-context'
import type { H5cTickContext } from './tick/h5c-context'
import type { ObservedItemUse } from './observed-item-use'

declare const __SCREENS_DEBUG__: boolean
declare const __APP_VERSION__: string
declare const __PERF_DEBUG__: boolean

const LOOK_SENSITIVITY = 0.0022
const WORLD_SEED = 20260728
const AUTOSAVE_INTERVAL_MS = 5_000
const SAVE_DEBOUNCE_MS = 500
const CRAFTING_STALE_RETRY_LIMIT = 4

const startup = createHostStartup({
  document,
  window,
  parent: requireElement('startup-root'),
  version: __APP_VERSION__,
  worldSeed: WORLD_SEED,
})
const hostLoading = createHostLoading(() => startup.crash('unexpected'))
const { reportLoading, failBoot, renderLoading } = hostLoading

// The capture harness switches the language on the title and startup screens too, where no game has registered its QA surface.
let titleMenu: TitleMenu | undefined
const installStartupQa = (): (() => void) | undefined => {
  if (!__SCREENS_DEBUG__) return undefined
  const setLanguage = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('setLanguage'),
    input: Schema.Literals(['ja', 'en']),
    output: Schema.Unknown,
    run: (language: 'ja' | 'en') => Effect.sync(() => {
      document.documentElement.lang = language
      Result.getOrThrow(applyUiLanguage(document.body, language))
      titleMenu?.changeLanguage(language)
      return null
    }),
  }
  const bridge = composeQaBridge(
    (namespaces) => createHostQaBridge([], namespaces),
    makeQaNamespaces([{ namespace: 'screens.debug', observe: {}, command: { setLanguage } }]),
  )
  if (Result.isFailure(bridge)) throw bridge.failure
  return installQaDispatch(globalThis, bridge.success)
}
let disposeStartupQa = installStartupQa()

type InventoryMode = 'player' | 'creative' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'

const INVENTORY_PRESENTATIONS = {
  player: { label: 'Inventory', width: 2, height: 2 },
  creative: { label: 'Creative Inventory', width: 0, height: 0 },
  craftingTable: { label: 'Crafting Table', width: 3, height: 3 },
  furnace: { label: 'Furnace', width: 0, height: 0 },
  chest: { label: 'Chest', width: 0, height: 0 },
  anvil: { label: 'Anvil', width: 0, height: 0 },
  enchanting: { label: 'Enchanting Table', width: 0, height: 0 },
} as const

const bootGame = async (
  route: SessionRoute,
  storage: HostStorage,
  releaseWorld: HeldWorldLock,
  search: string,
  signal: AbortSignal,
  leave: () => void,
  updateUrl: (href: string) => void,
  cleanupStarted: () => void,
): Promise<HostGameSession | undefined> => {
  const gameplayScope = Effect.runSync(Scope.make())
  const gameplayScopeOwner = createHostScopeOwner(gameplayScope)
  let releaseVisit = (): Promise<void> => releaseWorld()
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.promise(() => releaseVisit())))
  let stopContextLoss = (): void => {}
  let abortClosing: Promise<void> | undefined
  const closeOnAbort = (): void => { stopContextLoss(); abortClosing ??= gameplayScopeOwner.closeIfOwned() }
  signal.addEventListener('abort', closeOnAbort, { once: true })
  let disposeEarlyQa: (() => void) | undefined
  try {
  signal.throwIfAborted()
  disposeStartupQa?.()
  disposeStartupQa = undefined
  titleMenu = undefined
  const { sessionId } = route
  const t1History = new URLSearchParams(window.location.search).get('qaT1History') === '1' ? createT1History(window.sessionStorage) : undefined
  let discardJournal = (): void => {}
  let closingSession = false
  let finishBrowserFrame: (() => void) | undefined
  const rejoined = takeRejoinMark(() => window.sessionStorage)
  const gameShell = requireElement('game-shell')
  const pauseRoot = requireElement('pause-root')
  const sessionOnboarding = requireElement('session-onboarding')
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => sessionOnboarding.replaceChildren())))
  const settingsRoot = requireElement('settings-root')
  let earlyQa: QaDispatchTransport | undefined
  const loadingHold = __SCREENS_DEBUG__ ? createScreensLoadingHold(Reflect.get(globalThis, '__SCREENS_LOADING_HOLD__')) : undefined
  const saveHold = __SCREENS_DEBUG__ ? createScreensFlushHold('holdSave') : undefined
  if (loadingHold !== undefined) {
    const bridge = createHostQaBridge([], makeQaNamespaces([{ namespace: 'screens.debug', observe: {}, command: { holdLoading: loadingHold.operation } }]))
    if (Result.isFailure(bridge)) throw bridge.failure
    disposeEarlyQa = installQaDispatch(globalThis, bridge.success.qaBridge)
    earlyQa = Reflect.get(globalThis, QA_GLOBAL_KEY) as QaDispatchTransport
  }
  const gameShellFocus = startHostSessionDisplay(gameShell, route, search, hostLoading)
  const worldVisit = createHostWorldVisit({ window, sessionId, releaseWorld, retainPageLifecycle: () => !gameplayScopeOwner.owned.get() && retainFailedVisit(document.body, startup.crashed()) })
  releaseVisit = worldVisit.dispose
  const canvas = requireCanvas('game-canvas')
  const screenshots = installHostScreenshots(canvas)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(screenshots.dispose)))
  const disposeHudToggle = installHostHudToggle(canvas)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(disposeHudToggle)))
  const hudParent = requireElement('hud-root')
  const saveIndicatorContainer = requireElement('save-indicator-root')
  const saveIndicator = createSaveIndicator(document, saveIndicatorContainer, {
    retry: () => requestBackgroundFlush(),
    exportFile: () => { void exportWorld() },
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(saveIndicator.dispose)))
  // Input and settings exist later in this boot; the freeze reads them only when it runs.
  const captureFreeze = createHostCaptureFreeze({
    clock: screensClock,
    getAnimations: () => document.getAnimations(),
    frozenInput: () => ({ input: inputApi, nativeInputQueue: inputState.nativeInputQueue, touchLook: inputState.touchLook }),
    refreshSettingsPersistence: () => settingsView.refreshPersistence(),
  })
  const notSavingBadge = createNotSavingBadge(document, gameShell)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(notSavingBadge.dispose)))
  const hostQuit = createHostQuit({
    document,
    window,
    parent: requireElement('quit-root'),
    worldName: () => sessionMetadata.name,
    multiplayer: () => multiplayer !== undefined,
    language: () => playerSettingsWrites.applied.language,
    lastSavedAt: () => hostSaveIndicator.lastSavedAt(),
    saveFailure: () => hostSaveIndicator.failure(),
    saveSession: async () => {
      await flushHold?.wait()
      await requestFlush('exit')
      await worldVisit.finish()
    },
    saveSettings: (again) => again
      ? retrySettingsWrites({ settingsWrites, runStorage, storageContext, getPlayerSettingsWrites: () => playerSettingsWrites })
      : drainSettingsWrites(settingsWrites),
    exportWorld: () => exportWorld(),
    leave: (withoutSaving) => {
      if (withoutSaving || releaseWorld.held()) discardJournal()
      leave()
    },
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: (timer) => window.clearTimeout(timer),
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(hostQuit.dispose)))
  const hostSaveIndicator = createHostSaveIndicator({
    render: saveIndicator.render,
    language: () => playerSettingsWrites.applied.language,
    retry: () => requestBackgroundFlush(),
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: (timer) => window.clearTimeout(timer),
    shouldRender: captureFreeze.shouldRender,
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(hostSaveIndicator.dispose)))
  const captionsParent = requireElement('sound-captions')
  const inventoryParent = requireElement('inventory-root')
  const tradeParent = requireElement('trade-root')
  const brewingParent = requireElement('brewing-root')
  const sessionOverlayParent = requireElement('session-overlay-root')
  const touchControlsParent = requireElement('touch-controls')
  const touchLookSurface = requireElement('touch-look-surface')
  const fpsValue = requireElement('fps-value')
  const { multiplayerStatus, multiplayerChat, multiplayerChatLog } = initializeHostSessionControls(fpsValue)
  const stageReport = document.body
  const dialogs = createHostDialogState()
  const inputState = createHostInputState()
  let brewingStatus = ''
  let activeVillagerId: string | undefined
  let tradeStatus = ''
  let inventoryMode: InventoryMode = 'player'
  let enchantmentSeed = WORLD_SEED
  const itemMetadata = createItemMetadataStore()
  const {
    customNames,
    droppedItemMetadata,
    droppedItemMetadataKey,
    equipmentMetadataKey,
    containerMetadataKey,
    containerMetadataLocation,
    sameItemMetadata,
    copyItemMetadata,
    deleteItemMetadata,
    moveItemMetadata,
  } = itemMetadata
  const droppedItemLifetime = createDroppedItemLifetimeTracker()
  // Not saved: a world reloaded while dead shows the death screen without these lines.
  let deathSummary: DeathSummary | undefined
  let lastDamageDetail: DeathDetail = {}
  let anvilName = ''
  let anvilStatus = ''
  let enchantingStatus = ''
  let paused = false

  const { touchControls, touchAvailable } = createHostTouchControls(gameShell)
  const disposeTouchLook = installHostTouchLook(touchLookSurface, inputState.touchLook.get, inputState.touchLook.set)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(disposeTouchLook)))

  // -------------------------------------------------------------------------
  // 1. Platform adapters
  // -------------------------------------------------------------------------
  //
  // Storage, audio, input, redstone, and renderer are constructed in
  // `./platform-adapters` and returned as one typed struct. The two closures
  // keep the adapters' pointer-lock / modal predicates reading this host's
  // live UI state instead of a stale copy of it.
  // Created before the adapters because their canvas click is the first way to ask for the lock.
  const pointer = createPointerStateController((run, ms) => {
    const handle = window.setTimeout(run, ms)
    return () => window.clearTimeout(handle)
  })
  const nativeMouse = createHostMouseDown(canvas, inputState.nativeInputQueue.get, inputState.nativeInputQueue.set, pointer)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(nativeMouse.dispose)))
  const releasePointerForOverlay = (): void => {
    if (document.pointerLockElement !== canvas) return
    pointer.send({ _tag: 'ReleaseForUi' })
    document.exitPointerLock()
  }
  const sessionOverlays = createHostSessionOverlays({
    factory: document,
    parent: sessionOverlayParent,
    language: () => playerSettingsWrites.applied.language,
    motion: () => resolveMotion(document, playerSettingsWrites.applied.reducedMotion),
    openCredits: () => { window.open(MUSIC_CREDITS_URL, '_blank', 'noopener') },
    releasePointer: releasePointerForOverlay,
  })
  const netOverlay = createHostNetOverlay({
    factory: document,
    parent: sessionOverlayParent,
    releasePointer: releasePointerForOverlay,
    sendChat: (message) => sendChat(message),
    probeServer: () => probeMultiplayerServer(multiplayer?.query.url),
    rejoin: () => {
      markRejoin(() => window.sessionStorage)
      window.location.reload()
    },
    quitToTitle: leave,
  })
  const stopInputPropagation = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) event.stopPropagation()
  }
  for (const eventName of ['keydown', 'keyup', 'mousedown'] as const) {
    sessionOverlayParent.addEventListener(eventName, stopInputPropagation)
    Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => sessionOverlayParent.removeEventListener(eventName, stopInputPropagation))))
  }
  bindPlayerListKey({
    on: (type, listener) => {
      const handle = (event: Event): void => listener(event as KeyboardEvent)
      window.addEventListener(type, handle)
      Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => window.removeEventListener(type, handle))))
    },
    capturing: () => multiplayer !== undefined && document.pointerLockElement === canvas,
    hold: netOverlay.holdPlayerList,
  })
  const gameplayOverlay: SessionModal = {
    isOpen: () => sessionOverlays.modal.isOpen() || netOverlay.modal.isOpen(),
    dismiss: () => { (netOverlay.modal.isOpen() ? netOverlay : sessionOverlays).modal.dismiss() },
  }
  const disposeContextLoss = startup.watchContextLoss(canvas)
  let contextLossStopped = false
  stopContextLoss = () => {
    if (contextLossStopped) return
    contextLossStopped = true
    disposeContextLoss()
  }
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(stopContextLoss)))
  const adapters = await makePlatformAdapters({
    scope: gameplayScope,
    search,
    updateUrl,
    addFinalizer: (finalizer) => Effect.runSync(Scope.addFinalizer(gameplayScope, finalizer)),
    addAsyncFinalizer: (finalizer) => Effect.runPromise(Scope.addFinalizer(gameplayScope, finalizer)),
    beginCaptureClick: nativeMouse.beginCaptureClick,
    storage,
    worldLockHeld: () => releaseWorld.held() && !worldVisit.superseded(),
    adoptionStorage: worldVisit.adoptionStorage,
    route,
    canvas,
    touchControls,
    pointer,
    ...createHostDialogPredicates(dialogs, () => paused),
  })
  signal.throwIfAborted()
  const {
    storageContext,
    runStorage,
    settingsWrites,
    audio,
    weatherAudio,
    queueEndAudio,
    placementAudio,
    loadedSession,
    liveRevision,
    sessionMetadata,
    isCreativeMode,
    initialDimension,
    inputContext,
    redstoneRuntime,
    softwareRenderer,
    worldRenderer,
  } = adapters
  hostLoading.describeWorld(sessionMetadata)
  reportLoading({ kind: 'preparing', stage: 'generation', progress: 0.25 })
  if (__SCREENS_DEBUG__) await loadingHold?.wait('generation-0.25', signal)
  signal.throwIfAborted()
  let playerSettingsWrites = initialPlayerSettingsWrites(adapters.playerSettings)
  const notifications = createHostNotifications({
    factory: document,
    createHoverElement: () => document.createElement('div'),
    parent: requireElement('notification-root'),
    language: () => playerSettingsWrites.applied.language,
    now: () => performance.now(),
    rejoined,
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(notifications.dispose)))
  const onboarding = installHostOnboarding(sessionOnboarding, () => playerSettingsWrites.applied.bindings)
  const onboardingGuide = installHostOnboardingGuide({
    parent: sessionOnboarding,
    settings: () => playerSettingsWrites.applied,
    touch: touchAvailable,
  })
  const music = initializeHostMusic(adapters.audioBackend, failBoot)
  if (music === undefined) return
  Effect.runSync(Scope.addFinalizer(gameplayScope, music.stop))

  type Dimension = SessionState['dimension']

  // -------------------------------------------------------------------------
  // 2a. The generated world, shared by gameplay and rendering
  // -------------------------------------------------------------------------
  //
  // ONE CONSTRUCTION. The gameplay adapter and the renderer-facing worldgen
  // store returned here wrap the same store instance, so a mined block cannot
  // disappear from collision while remaining visible (or vice versa).
  const workstations = restoreHostWorkstations(
    loadedSession, { customNames, containerMetadataLocation }, failBoot,
  )
  if (workstations === undefined) return
  const { restoredWorkstations } = workstations
  const hostSleep = createHostSleepState(workstations.respawnLocation)
  // The server owns the world's seed, so the connection comes first and the
  // world is generated from the seed the server announces. When that differs
  // from the saved world's seed, the saved world is neither read nor written.
  const multiplayerConnection = await connectHostMultiplayer(sessionId, search, failBoot)
  if (multiplayerConnection === undefined) return
  let disconnecting: Promise<void> | undefined
  const disconnectMultiplayer = (): Promise<void> => {
    if (disconnecting === undefined) {
      disconnecting = leaveHostMultiplayer(multiplayerConnection.multiplayer)
      void disconnecting.catch(() => {})
    }
    return disconnecting
  }
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.promise(disconnectMultiplayer)))
  signal.throwIfAborted()
  const worldHandshake = await joinHostForWorldSeed(multiplayerConnection, WorldId.make(initialDimension), failBoot)
  signal.throwIfAborted()
  if (worldHandshake === undefined) return
  const sessionWorld = await initializeHostWorld({
    loadedSession,
    initialDimension,
    worldSeed: (route.kind === 'create' ? route.seed : undefined) ?? WORLD_SEED,
    bonusChestEnabled: route.kind === 'create' && route.bonusChest === true,
    serverSeed: worldHandshake.seed,
    recipeTable: adapters.sessionRecipes.table,
    storageContext,
    runStorage,
    droppedItemLifetime,
    droppedItemMetadata,
    droppedItemMetadataKey,
    droppedItemMetadataFromBehaviour,
  }, failBoot)
  signal.throwIfAborted()
  if (sessionWorld === undefined) return
  const {
    activeSeed,
    bonusChest,
    savingSuspended,
    hasSavedChunk,
    restored,
    archive,
    serverBlocks,
    world: generatedWorld,
    chunkSourceFor,
    entities: initialEntities,
    snapshotEntityRosters,
    loadedSessionState,
  } = sessionWorld
  const brewingStands = makeBrewingStands(loadedSessionState?.brewing)
  enchantmentSeed = workstations.enchantmentSeed(activeSeed)
  const { mark: markSessionDirty, install: installMarkSessionDirty } = createHostDirtyMarker()
  const furnaceStates = createFurnaceStates(loadedSession)
  const pendingFurnaceAdvances = new Map<string, string>()
  const deferredFurnaceAdvanceSecs = new Map<string, number>()
  const pendingFurnaceExperience: Array<NonNullable<import('@nerima-games/mc-sim').FurnaceState['output']>> = []
  let getContainerDropTick = () => 0
  const hostOwners = await initializeHostOwners({
    generatedWorld, loadedSessionState, initialEntities, sessionId, failBoot, perfDebug: __PERF_DEBUG__, serverSeed: worldHandshake.seed,
    isMultiplayer: multiplayerConnection.multiplayer !== undefined,
    getChunkStore: (dimension) => getOrCreateDimensionChunkContext(dimension).chunkStore,
    containerBreak: {
      metadata: itemMetadata, getTick: () => getContainerDropTick(), markDirty: () => markSessionDirty(), furnaceStates, brewing: brewingStands,
      finishFurnaceBreak: (key, furnace) => finishHostFurnaceBreak({
        furnaceStates, deferredFurnaceAdvanceSecs, pendingFurnaceAdvances, pendingFurnaceExperience,
      }, key, furnace),
    },
  })
  signal.throwIfAborted()
  if (hostOwners === undefined) return
  const { initialSpawnPose, initialSpawnDimension, time, worldSpawn, getCompassSpawn, weather, hostChunkStores, hostWorldWrite, ownerIds, ownerBacked, world } = hostOwners
  const stageTimings = makeStageTimings(performance)
  const gpuFrameTimer = makeGpuFrameTimer(canvas.getContext('webgl2'), softwareRenderer)
  const { debugOverlay, dispose: disposeDebugOverlay } = createHostDebugOverlay({
    gameShell,
    player: world.player,
    time,
    worldRenderer,
    bindToggle: adapters.bindDebugOverlayToggle,
    readTarget: Effect.suspend(() => readDebugTarget()),
    chunkStore: () => currentChunkStore,
    gpu: gpuFrameTimer,
    quality: adapters.graphicsQuality.preset,
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(disposeDebugOverlay)))
  let debugObservation: DebugTargetObservation | undefined
  const readDebugTarget = () => Effect.gen(function* () {
    const targeted = yield* targetedBlock()
    if (targeted === undefined) {
      debugObservation = undefined
      return undefined
    }
    const cell = yield* Effect.fromResult(blockPositionOfPosition(targeted.position))
    const { dimension } = (yield* world.player.snapshot).state.pose.feetPosition
    const storage = yield* world.inventory.storageSnapshot
    const slot = inventoryInteractionState.selectedHotbarIndex.get()
    const enchanted = projectEnchantedItem(storage.inventory.slots[slot], storage.inventoryDurability[slot])
    const mining = inputState.miningProgress.get()
    const { state: cropState } = yield* gameplayCommit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
    const cropKey = cropLocationKey({ dimension, position: cell })
    const frame = endPortalFrames.get(endPortalFrameKey(cell))
    const framesInRoom = targeted.block === END_PORTAL_BLOCK.FRAME_EMPTY || targeted.block === END_PORTAL_BLOCK.FRAME_FILLED
      ? yield* countFramesInRoom(cell, (position) => currentChunkStore.getBlock(asBlockPosition(position)).pipe(
        Effect.map((reading) => reading._tag === 'Block' && reading.block === END_PORTAL_BLOCK.FRAME_FILLED),
      ))
      : undefined
    const targetedState = yield* currentChunkStore.getBlockWithState(asBlockPosition(cell))
    debugObservation = {
      language: playerSettingsWrites.applied.language,
      position: cell,
      block: BlockId(targeted.block),
      heldItem: storage.inventory.slots[slot]?.item ?? null,
      efficiencyLevel: enchanted === null ? EnchantmentLevel(0) : enchantmentLevel(enchanted, 'efficiency'),
      miningFraction: mining !== null && mining.blockKey === blockPositionKeyOf(cell) ? miningProgressFraction(mining) : undefined,
      comparatorMode: targetedState._tag === 'Block' && targetedState.state?.['mode'] === 'subtract' ? 'subtract' : 'compare',
      signalLevel: Option.getOrUndefined(yield* observeSignalLevel(redstoneRuntime, dimension, cell)),
      crop: cropState.crops.find((crop) => cropLocationKey(crop) === cropKey),
      endFrame: {
        facing: frame?.facing,
        filledInRoom: framesInRoom,
      },
    }
    return debugTarget(debugObservation)
  })
  // Containers are not owner state, so they are still restored locally.
  await restoreHostInitialWorld(loadedSessionState, isCreativeMode, world.inventory)
  if (Option.isSome(bonusChest)) await Effect.runPromise(initializeBonusChest(world.inventory, bonusChest.value))
  // A WorldWriteBatch names its dimension by the branded DimensionId. Every
  // host Dimension is a DimensionIdSchema input, so the three ids are decoded
  // once here and a decode failure stops the boot like any other.
  const dimensionIds = await decodeHostDimensionIds(failBoot)
  if (dimensionIds === undefined) return
  const writeBlocksThroughPort = createHostBlockWriter(hostWorldWrite, dimensionIds)
  const gameplayBrewingService = await Effect.runPromise(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
  const mapService = await Effect.runPromise(makeMapService(GAMEPLAY_MAPS_OWNER_ID, makeMapSurface(hostChunkStores), mapColorForBlock))
  const gameplayEventContext = await Effect.runPromise(Layer.buildWithScope(
    DomainEventBusLayer(Schema.decodeUnknownSync(EventSubscriberCapacitySchema)(256)),
    gameplayScope,
  ))
  const crosshairFeedback = createCrosshairFeedbackRuntime({
    document,
    parent: hudParent,
    language: () => playerSettingsWrites.applied.language,
    pose: () => Effect.runSync(world.player.pose),
  })
  const hitFeedback = Effect.runSync(createHitFeedback({
    crosshairFeedback,
    renderer: worldRenderer,
    dimension: () => currentChunkContext.dimension,
  }))
  const gameplayEventBus = notifications.observeBus(hitFeedback.observeBus(Context.get(gameplayEventContext, DomainEventBus)))
  const gameplayCommit = await Effect.runPromise(makeHostGameplayCommit({
    coordinator: hostWorldWrite.coordinator,
    brewingService: gameplayBrewingService,
    mapService: {
      ...mapService,
      planExplore: (snapshot, id, location) => mapService.planExplore(snapshot, id, location).pipe(
        Effect.tap((plan) => plan.changes.length === 0 ? Effect.void : Effect.sync(() => markSessionDirty())),
      ),
    },
    eventBus: gameplayEventBus,
  }))
  // State reads and stateful edits (doors, stairs, crop ages, saplings) for
  // the gameplay stages, committed through the same coordinator.
  const gameplayBlockStateWorld = makeHostGameplayBlockStateWorld({
    coordinator: hostWorldWrite.coordinator,
    chunkStores: hostChunkStores,
    dimensionIds,
  })
  const { trades: snapshotGameplayVillagerTrades, brewing: snapshotGameplayBrewing } =
    createHostWorkstationSnapshots(gameplayCommit.coordinator, gameplayBrewingService)
  // The survival-hunger stage ticks the vitals owner itself (I4); host code
  // reaches the same runtime through `gameplayState.survivalHunger`.
  const gameplayState = await Effect.runPromise(makeGameplayFrameStateForOwner({
    coordinator: hostWorldWrite.coordinator,
    vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
  }))
  getContainerDropTick = () => Effect.runSync(Ref.get(gameplayState.tickCount))
  const hostDifficulty = createHostDifficulty({
    metadata: sessionMetadata,
    survivalHunger: gameplayState.survivalHunger,
    markDirty: () => { markSessionDirty() },
  })
  const villagerResidents = createHostVillagerResidents(loadedSession)
  await restoreHostWorldServices({ state: loadedSessionState, time, weather, gameplayState, gameplayCommit })
  const hostEndCrystals = restoreHostEndCrystals({
    state: loadedSessionState,
    seed: activeSeed,
    isMultiplayer: multiplayerConnection.multiplayer !== undefined,
    gameplayState,
    coordinator: hostWorldWrite.coordinator,
  }, failBoot)
  if (hostEndCrystals === undefined) return
  const hostEnd = createHostEndPortalState(loadedSession)
  const statistics = Effect.runSync(makeStatisticsService(loadedSessionState?.statistics))
  const achievements = Effect.runSync(createHostAchievements({
    coordinator: hostWorldWrite.coordinator,
    statistics,
    eventBus: gameplayEventBus,
    ticksTotal: () => hostFrame.ticksTotal.get(),
    markDirty: () => { markSessionDirty() },
  }))
  const levelUps = createHostLevelUps({
    eventBus: gameplayEventBus,
    position: Effect.all([world.player.pose, world.player.dimension]).pipe(
      Effect.map(([{ feetPosition }, dimension]) => ({ ...feetPosition, dimension })),
    ),
    ticksTotal: () => hostFrame.ticksTotal.get(),
  })
  let endingSeen = loadedSessionState?.endingSeen ?? false
  const hostWither = createHostWitherState(loadedSession)
  const hostDragon = createHostDragonState(gameplayState.enderDragonEncounter.snapshot, () => multiplayer !== undefined)
  const endPortalFrames = hostEnd.frames
  const { snapshot: endDragonSnapshot, position: endDragonPosition } = hostDragon

  const { presentWeather, presentWeatherRuntime } = createHostWeatherPresentation({
    canvas,
    time,
    worldRenderer,
    weatherAudio,
    adapters,
    activeSeed,
    getAuthoritativeLightning: () => authoritativeLightning,
    getChunkContext: () => currentChunkContext,
  })
  presentWeather(Effect.runSync(weather.snapshot))

  const levelOfDetail = createHostLevelOfDetail(() => playerSettingsWrites.applied.renderDistance, world.player.pose)
  const initialDimensionState = createInitialHostDimension(worldRenderer, initialDimension, world, failBoot, __PERF_DEBUG__, levelOfDetail)
  if (initialDimensionState === undefined) return
  const { dimensionContexts, initialChunkContext } = initialDimensionState
  let currentChunkContext = initialChunkContext
  const hostRedstone = createHostRedstoneState(loadedSession)
  const {
    leverStates,
    poweredRails,
    pressurePlateOccupancy,
    redstoneLampTransitionLog,
    pressurePlateObservation,
  } = hostRedstone
  const hostVehicle = createHostVehicleState(loadedSession)
  let sprintDenied = false
  const { vehicleService, vehicleList, vehicleById, replaceVehicle, applyAuthoritativeVehicle, localVehicleOccupant } = createHostVehicles({
    loadedSession,
    state: hostVehicle,
    getMultiplayerPlayer: () => multiplayer?.query.player,
  })
  const hostFishing = createHostFishingState()
  let networkFishingState: { readonly phase: 'idle' | 'waiting' | 'bite' | 'escaped'; readonly result: string } = { phase: 'idle', result: 'idle' }
  const hostSwimming = createHostSwimmingState()
  let footstepRuntimeState = initialFootstepRuntimeState()
  const portalStates = createPortalStates(loadedSession)
  let activeFurnaceKey: string | undefined
  let activeChestId: string | undefined

  const getOrCreateDimensionChunkContext = createDimensionChunkContextResolver(
    dimensionContexts, worldRenderer, activeSeed, chunkSourceFor, __PERF_DEBUG__, levelOfDetail,
  )

  const currentChunkStore = createActiveChunkStore(world.chunkStore, () => currentChunkContext)
  let activeEnchantingTable: { at: ReturnType<typeof blockPosition>; dimension: Dimension } | undefined
  const getEnchantingTable = () => {
    if (activeEnchantingTable === undefined || activeEnchantingTable.dimension !== currentChunkContext.dimension) return undefined
    const { at } = activeEnchantingTable
    const bookshelfCount = countHostBookshelves(at, (pos) => {
      const reading = Effect.runSync(currentChunkStore.getBlock(pos))
      return reading._tag === 'Block' ? reading.block : undefined
    })
    return bookshelfCount === undefined ? undefined : { at, bookshelfCount }
  }

  const hostSave = createHostSaveState()

  // Every world read or write from outside the frame fiber goes through this:
  // DOM handlers and QA operations are queued for the next frame boundary, and
  // work that cannot wait for a frame (saves, the hidden-tab pump) runs under
  // the frame lock. Queued writes have no typed failure; a throw in one is a
  // defect that stops the loop like any other frame defect.
  const { frameBoundary, deferToFrameBoundary } = createHostFrameBoundary()
  const snapshotFishing = createHostFishingSnapshot(hostFishing, () => multiplayer !== undefined, () => networkFishingState.phase)
  let snapshotWorkstationItems = (): SessionState['workstationItems'] => loadedSessionState?.workstationItems
  if (multiplayerConnection.multiplayer === undefined && loadedSessionState === undefined) {
    worldVisit.create({ metadata: hostDifficulty.sessionMetadata, storage: storageContext })
  }
  const saveCoordinator = createHostSessionSave({
    archive,
    onProgress: (chunk, total) => hostSaveIndicator.progress(chunk, total),
    quit: hostQuit,
    onFailure: reportHostPersistenceFailure,
    dimensionContexts: () => [...dimensionContexts.values()],
    currentGeneration: hostSave.dirtyGeneration.get,
    savedGeneration: hostSave.savedGeneration,
    frameBoundary,
    snapshot: () => ({
      seed: activeSeed,
      owned: () => snapshotOwnedSessionState(hostWorldWrite.coordinator, ownerIds, snapshotEntityRosters),
      containerStorage: world.inventory.containerStorageSnapshot,
      time: time.snapshot,
      worldSpawn: worldSpawn.snapshot,
      weather: weather.snapshot,
      levers: () => [...leverStates.values()],
      redstoneOutputs: redstoneContainerRuntime.savedRedstoneOutputs,
      furnaces: () => [...furnaceStates.values()],
      portals: () => [...portalStates.values()],
      villagers: () => [...villagerResidents.values()],
      trades: snapshotGameplayVillagerTrades,
      brewing: brewingStands.snapshot(gameplayBrewingService, gameplayCommit.coordinator),
      statusEffects: () => snapshotStatusEffects(gameplayState, gameplayCommit),
      wither: () => snapshotWitherRuntime(hostWither.runtime.get()),
      fishing: snapshotFishing,
      vehicles: vehicleList,
      mountedVehicleId: hostVehicle.mountedVehicleId.get,
      end: () => snapshotHostEndState(hostEnd, endDragonSnapshot(), hostEndCrystals.destroyedIds()),
      statistics: statistics.snapshot,
      endingSeen: () => endingSeen,
      enchantmentSeed: () => enchantmentSeed,
      customNames,
      workstationItems: () => snapshotWorkstationItems(),
      deathDropDimension: () => deathDropDimension,
      respawn: hostSleep.respawnLocation.get,
    }),
    sessionId,
    sessionMetadata: hostDifficulty.sessionMetadata,
    runStorage,
    storageContext,
    baseRevision: liveRevision,
    loadedSession: Option.isSome(loadedSession),
    journalStorage: () => window.localStorage,
    journalPersistent: storage.kind !== 'memory',
    worldLockHeld: () => releaseWorld.held() && !worldVisit.superseded(),
    journalEnabled: () => storage.kind !== 'memory' && !savingSuspended && !startup.crashed(),
    finishFrame: () => finishBrowserFrame?.(),
    superseded: worldVisit.superseded,
    onPublished: () => { worldVisit.saved(); t1History?.published() },
    // Only a creation URL changes: a load URL can carry a multiplayer query to keep.
    // A world held in memory does not outlive the page, so no load URL can open it.
    ...(route.kind === 'create' && storage.kind !== 'memory' ? { onFirstPublished: () => {
      if (worldVisit.superseded()) return
      const href = keepMultiplayerQuery(sessionHref(sessionId), search)
      updateUrl(href)
    } } : {}),
  })
  discardJournal = saveCoordinator.discardJournal
  worldVisit.beforeRelease(saveCoordinator.pagehide)
  worldVisit.drainWith(saveCoordinator.quiesce)
  const worldExportNotice = createWorldExportNotice(document, saveIndicator.root)
  const stopWatchingSaveState = clearOnSaveStateChange(saveIndicatorContainer, () => worldExportNotice(''))
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(stopWatchingSaveState)))
  const exportWorld = createHostWorldExport({
    capture: saveCoordinator.capture,
    sessionId,
    metadata: sessionMetadata,
    language: () => playerSettingsWrites.applied.language,
    exportedAt: () => Effect.runSync(browserClock.wallClockEpochMillis),
    download: downloadBlob,
    notify: worldExportNotice,
  })
  const spawnPose = await Effect.runPromise(world.player.pose)
  const STREAM_RADIUS_CHUNKS = configureHostWorldCanvas(canvas, activeSeed, restored, softwareRenderer)
  let displayedStreamRadius = STREAM_RADIUS_CHUNKS
  let chunksStreamedIn = 0
  let chunksDropped = 0
  const loadChunk = makeStructureChunkLoader({
    inventory: world.inventory,
    hasSavedChunk,
    // The initial chunks stream in before `multiplayer` is destructured from the connection below.
    isMultiplayer: () => multiplayerConnection.multiplayer !== undefined,
    markSessionDirty: () => markSessionDirty(),
  })
  const { streamAround, retainDimensionResidents } = makeChunkStreaming({
    loadChunk,
    streamRadiusChunks: () => {
      const radius = playerSettingsWrites.applied.renderDistance ?? STREAM_RADIUS_CHUNKS
      if (radius !== displayedStreamRadius) {
        canvas.setAttribute('data-stream-radius', String(radius))
        displayedStreamRadius = radius
      }
      return radius
    },
    activeSeed,
    canvas,
    coordinator: hostWorldWrite.coordinator,
    villagerResidents,
    saveCoordinator,
    getMarkSessionDirty: () => markSessionDirty,
    markRedstoneDirty: () => { hostRedstone.redstoneDirty.set(true) },
    getChunksStreamedIn: () => chunksStreamedIn,
    setChunksStreamedIn: (count) => { chunksStreamedIn = count },
    getChunksDropped: () => chunksDropped,
    setChunksDropped: (count) => { chunksDropped = count },
  })

  const containerMachineStatus = createContainerMachineStatus()
  const redstoneContainerRuntime = makeHostRedstoneContainerRuntime({
    containerMachineStatus,
    dimensionContexts,
    world: { inventory: world.inventory, entities: ownerBacked.entityManager },
    writeBlocks: writeBlocksThroughPort,
    leverStates,
    redstoneOutputs: hostRedstone.redstoneOutputs,
    pressurePlateOccupancy,
    poweredRails,
    isMultiplayer: () => multiplayer !== undefined,
    currentDimension: () => currentChunkContext.dimension,
    setRedstoneDirty: hostRedstone.redstoneDirty.set,
    redstoneRuntime,
    fireDispenser: makeFireDispenser({
      coordinator: hostWorldWrite.coordinator,
      launch: (arrow) => {
        const { projectileRuntimeState } = hostProjectile
        projectileRuntimeState.set(launchRuntimeProjectile(projectileRuntimeState.get(), arrow))
      },
    }),
    customNames,
    droppedItemMetadata,
    containerMetadataKey,
    copyItemMetadata,
    deleteItemMetadata,
    sameItemMetadata,
    droppedItemMetadataKey,
    getGameplayTick: () => Effect.runSync(Ref.get(gameplayState.tickCount)),
    asBlockPosition,
    leverKeyOf,
  }, () => markSessionDirty)
  const {
    syncRedstoneSnapshot,
    containerIdForStorageBlock,
    applyHopperTransfer,
    observeHopper,
    applyDispenserTrigger,
    applyDropperTrigger,
    applyPoweredPistonTransition,
  } = redstoneContainerRuntime

  reportLoading({ kind: 'preparing', stage: 'generation', progress: 0.5 })
  const yieldWhileBooting = (schedule: (done: () => void) => void): Promise<void> => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const abort = (): void => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    schedule(() => { signal.removeEventListener('abort', abort); resolve() })
  })
  if (__SCREENS_DEBUG__) await loadingHold?.wait('generation-0.5', signal)
  signal.throwIfAborted()
  if (!await streamInitialHostChunks(
    () => { signal.throwIfAborted(); return streamAround(currentChunkContext, spawnPose.feetPosition.x, spawnPose.feetPosition.z, { minimum: 4, budgetMs: 8, now: () => performance.now() }) },
    failBoot,
    (done, total) => reportLoading({ kind: 'preparing', stage: 'generation', progress: 0.5 + done / total * 0.25 }),
    () => yieldWhileBooting((resolve) => { requestAnimationFrame(resolve) }),
  )) return
  signal.throwIfAborted()
  reportLoading({ kind: 'preparing', stage: 'render-preparation', progress: 0.75 })
  if (__SCREENS_DEBUG__) await loadingHold?.wait('render-preparation-0.75', signal)
  signal.throwIfAborted()

  const initialMeshContext = currentChunkContext
  const initialMeshChunks = Effect.runSync(initialMeshContext.worldgenChunkStore.loadedCoords)
  enqueueInitialMeshes(initialMeshChunks, initialMeshContext.enqueueRenderUpdate)
  const initialMeshBatches = Math.ceil(initialMeshChunks.length / MAX_CHUNK_UPDATES_PER_FRAME)
  const initialMeshResult = await prepareInitialMeshes({
    batches: initialMeshBatches,
    update: async () => {
      signal.throwIfAborted()
      await Effect.runPromise(initialMeshContext.renderAttachment.update)
      const faults = await Effect.runPromiseExit(drainChunkRenderFaults([initialMeshContext]))
      if (Exit.isSuccess(faults)) return true
      failBoot('initial chunk meshing failed', Cause.squash(faults.cause))
      return false
    },
    complete: () => initialMeshChunks.every((chunk) => Effect.runSync(initialMeshContext.renderAttachment.chunkStatistics(chunk)) !== undefined),
    progress: (completed, total) => reportLoading({ kind: 'preparing', stage: 'render-preparation', progress: 0.75 + 0.25 * completed / total }),
    yieldToBrowser: () => yieldWhileBooting((resolve) => { window.setTimeout(resolve, 0) }),
  })
  if (initialMeshResult === 'failed') return
  signal.throwIfAborted()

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
  const playEnchantCueAtPlayer = makeEnchantCueAtPlayer(audio, () => Effect.runSync(playerApi.pose).feetPosition)
  installHostAudioListener(adapters, playerApi)
  const inputApi = Context.get(inputContext, InputService)
  const hostGamepad = makeHostGamepadInput(inputApi, browserGamepadSource(navigator))
  const simState = await Effect.runPromise(makeSimFrameState)
  let environmentalContactDamageState = INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE
  let voidDamageState = INITIAL_VOID_DAMAGE_STATE
  let suffocationDamageState = INITIAL_SUFFOCATION_DAMAGE_STATE
  let simulationElapsedSecs = 0
  const { isGameplayBlockSolid, simPhysicsConfig } = createHostPhysics(currentChunkStore, {
    stepHeight: PLAYER_STEP_HEIGHT_M,
    walkSpeed: WALK_SPEED_M_PER_S,
    jumpSpeed: JUMP_SPEED_M_PER_S,
    openBelowWorld: multiplayerConnection.multiplayer === undefined,
  })
  const { isStandingOnCell, environmentalContactCellsForPose, environmentalContactsForPose, eyeBlocksForPose } =
    createHostEnvironmentalContacts(currentChunkStore)
  const resetSimState = (physicsEnabled: boolean): void => resetHostSimState({
    resetBowUse,
    resetEnvironmentalContactDamage: () => { environmentalContactDamageState = INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE },
    resetVoidDamage: () => { voidDamageState = INITIAL_VOID_DAMAGE_STATE },
    resetSuffocationDamage: () => { suffocationDamageState = INITIAL_SUFFOCATION_DAMAGE_STATE },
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
    markRedstoneDirty: () => { hostRedstone.redstoneDirty.set(true) },
  }, dimension)
  let blockBreakCounters: BlockBreakCounters = EMPTY_BLOCK_BREAK_COUNTERS
  let placementsRequested = 0
  window.addEventListener('mousedown', nativeMouse.mouseDown, true)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => window.removeEventListener('mousedown', nativeMouse.mouseDown, true))))
  let nextItemUseRequestId = 0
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
    loadChunk,
    onChunkStreamedIn: () => incrementHostChunkCount(
      mutableState(() => chunksStreamedIn, (value) => { chunksStreamedIn = value }),
    ),
    markSessionDirty: () => markSessionDirty(),
  })
  Effect.runSync(syncPortalCandidateSnapshots())
  const observedMobDrops: Array<MobDropEvent & { readonly renderId: string }> = []
  let nextMobDropId = 0
  let mobDeathMemory = INITIAL_MOB_DEATH_MEMORY
  let lastObservedItemUse: ObservedItemUse | undefined
  let eating: import('./tick/eating').Eating | undefined
  let useSpent = false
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
  let bowFeedbackActive = false
  const hostProjectile = createHostProjectileState()
  const hostEye = createHostEyeOfEnderState()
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
  const pendingMiningToolDamage: Array<{
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly blockId: number
    readonly slotIndex: number
    readonly item: ItemStack['item']
    readonly wear: number
  }> = []
  const pendingBlockBreakConfirmations: Array<{
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly blockId: number
  }> = []

  const {
    multiplayer,
    multiplayerInboundStage,
    multiplayerOutboundStage,
    requiredSleepRatio,
  } = multiplayerConnection
  let authoritativeLightning: Readonly<{ sequence: number; at: Vec3; expiresAtSecs: number }> | undefined
  const multiplayerEntities = new Map<string, AuthoritativeEntityState>()
  const pickupRetryTicks = new Map<string, number>()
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

  const updatePlayerStorage = createPlayerStorageUpdate(world.inventory)
  const multiplayerClientContext: MultiplayerClientContext = {
    multiplayer,
    ui: {
      canvas,
      multiplayerStatus,
      multiplayerChat,
      multiplayerChatLog,
      recordChat: netOverlay.recordChat,
    },
    state: {
      inventoryOpen: dialogs.inventoryOpen,
      get inventoryMode() { return inventoryMode },
      set inventoryMode(value) { inventoryMode = value },
      tradeOpen: dialogs.tradeOpen,
      get activeVillagerId() { return activeVillagerId },
      set activeVillagerId(value) { activeVillagerId = value },
      brewingOpen: dialogs.brewingOpen,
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
      get eyeOfEnderRuntimeState() { return hostEye.eyeOfEnderRuntimeState.get() },
      set eyeOfEnderRuntimeState(value) { hostEye.eyeOfEnderRuntimeState.set(value) },
      get sleepRuntimeState() { return hostSleep.sleepRuntimeState.get() },
      set sleepRuntimeState(value) { hostSleep.sleepRuntimeState.set(value) },
      get witherRevision() { return hostWither.revision.get() },
      set witherRevision(value) { hostWither.revision.set(value) },
      get witherRuntimeState() { return hostWither.runtime.get() },
      set witherRuntimeState(value) { hostWither.runtime.set(value) },
      get authoritativeEnderDragonSnapshot() { return hostDragon.authoritative.get() },
      set authoritativeEnderDragonSnapshot(value) { hostDragon.authoritative.set(value) },
      get enderDragonRevision() { return hostDragon.revision.get() },
      set enderDragonRevision(value) { hostDragon.revision.set(value) },
      get redstoneDirty() { return hostRedstone.redstoneDirty.get() },
      set redstoneDirty(value) { hostRedstone.redstoneDirty.set(value) },
      get leverStates() { return leverStates },
      get poweredRails() { return poweredRails },
      get fishingResult() { return hostFishing.fishingResult.get() },
      set fishingResult(value) { hostFishing.fishingResult.set(value) },
      get networkFishingState() { return networkFishingState },
      set networkFishingState(value) { networkFishingState = value },
      get furnaceStates() { return furnaceStates },
      get activeFurnaceKey() { return activeFurnaceKey },
      set activeFurnaceKey(value) { activeFurnaceKey = value },
      get activeChestId() { return activeChestId },
      set activeChestId(value) { activeChestId = value },
      get selectedHotbarIndex() { return inventoryInteractionState.selectedHotbarIndex.get() },
      set selectedHotbarIndex(value) { inventoryInteractionState.selectedHotbarIndex.set(value) },
      get chestStatus() { return storageFocusState.chestStatus.get() },
      set chestStatus(value) { storageFocusState.chestStatus.set(value) },
      get furnaceStatus() { return storageFocusState.furnaceStatus.get() },
      set furnaceStatus(value) { storageFocusState.furnaceStatus.set(value) },
      get authoritativeLightning() { return authoritativeLightning },
      set authoritativeLightning(value) { authoritativeLightning = value },
      get multiplayerEntities() { return multiplayerEntities },
      pickupRetryTicks,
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
      ticksTotal: () => hostFrame.ticksTotal.get(),
      world,
      updatePlayerStorage,
      playerSlotStack: createPlayerSlotStack(world.inventory),
      gameplayState,
      gameplayCommit,
      playerApi,
      time,
      weather,
      currentChunkContext: () => currentChunkContext,
      getEnchantingTable,
      getOrCreateDimensionChunkContext,
      rememberServerBlock: serverBlocks.record,
      leverKeyOf,
      vehicleById,
      vehicleService,
      applyAuthoritativeVehicle,
      alignActiveDimension: (dimension) => { alignActiveDimension(dimension) },
      resetSimState,
      presentWeather,
      queueEndAudio,
      playEnchantCueAtPlayer,
      audio,
      endDragonPosition,
      craftingStaleRetryLimit: CRAFTING_STALE_RETRY_LIMIT,
    },
    callbacks: {
      getInventoryInteraction: () => inventoryInteraction,
      renderPlayerUi: () => renderPlayerUi(),
      renderTradeUi: () => renderTradeUi(),
      renderBrewingUi: () => renderBrewingUi(),
      setInventoryOpen: (open) => setInventoryOpen(open),
      slotCommandSettled: (channel, accepted) => slotCommandSettled(channel, accepted),
    },
  }
  const multiplayerClientApi = createMultiplayerClient(multiplayerClientContext)
  const sendChat = (message: string): void => {
    // Single player has no server to echo the line back.
    if (multiplayer === undefined) return netOverlay.recordChat('Player', message)
    const command = makeMultiplayerChatCommand(multiplayer, multiplayerHandshakeComplete, message)
    if (command !== undefined) Effect.runSync(multiplayer.host.enqueueOutbound(command))
  }
  // A connection that never authenticated was rejected, not lost; retrying cannot help it.
  let multiplayerAuthenticated = false
  const renderNetwork = (nowSecs: number): void => {
    if (multiplayer === undefined) return netOverlay.update(nowSecs, undefined)
    const { transport } = multiplayer
    multiplayerAuthenticated ||= transport.isAuthenticated()
    const latencyMs = transport.heartbeat()
    const limitReason = transport.limitReason()
    if (limitReason !== undefined) {
      multiplayerStatus.textContent = limitReason
      multiplayerStatus.hidden = false
    }
    netOverlay.update(nowSecs, {
      closed: multiplayerAuthenticated && transport.state() === 'closed',
      latencyMs,
      server: new URL(multiplayer.query.url).host,
      players: [String(multiplayer.query.name).slice(0, 64), ...[...multiplayer.players.values()].map((remote) => String(remote.name).slice(0, 64))],
    })
  }
  const {
    enqueueMultiplayerPlayerMove,
    drainMultiplayerInbound,
    sendVitalsCommand,
    sendPortalUseCommand,
    sendEndProgressCommand,
    sendToggleLeverCommand,
    sendInventoryCommand,
    sendInventorySelection,
    sendItemThrow,
    sendVillagerTradeCommand,
    sendEntityCommand,
    sendFacilityCommand,
    pumpPlayerDamage,
    drainPlayerDamageInbound,
    requestCrafting,
    drainCraftingInbound,
    requestBrewing,
    isBrewingOpenPending,
    requestAnvil,
    drainAnvilInbound,
    requestEnchanting,
    drainEnchantingInbound,
    requestIdFor,
  } = multiplayerClientApi
  const networkVehicles = createHostNetworkVehicles({
    entities: multiplayerEntities,
    player: () => multiplayer?.query.player,
    sendEntityCommand,
  })
  const enterPortal = portalUseOnFoot(networkVehicles, sendPortalUseCommand)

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

  const screenshotDrawPort = makeScreenshotDrawPort(gpuFrameTimer.timeDraws(adapters.worldRenderer), screenshots.runtime)
  const perspective = createHostPerspective(canvas)
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(adapters.bindPerspectiveToggle(perspective.cycle))))
  let motion = resolveMotion(document, playerSettingsWrites.applied.reducedMotion)
  const viewBobbing = createViewBobbing(canvas, {
    enabled: () => playerSettingsWrites.applied.viewBobbing && motion === 'full' && perspective.current() === 'first',
    walking: () => Effect.runSync(Ref.get(simState.isGrounded))
      && hostVehicle.mountedVehicleId.get() === undefined
      && !hostSwimming.swimmingState.get().active,
  })

  const composed = await composeHostStages({
        services,
        renderQuality: adapters.graphicsQuality.quality,
        draw: viewBobbing.drawPort(perspective.drawPort(hitFeedback.drawPort(screenshotDrawPort), cellSolidity(isGameplayBlockSolid))),
        chunkSync: activeDimensionChunkSync(() => currentChunkContext),
        uiFrameState,
        simState,
        gameplayState,
        gameplayCommit,
        gameplayBlockStateWorld,
        markRedstoneDirty: () => { hostRedstone.redstoneDirty.set(true) },
        isActiveDimension: (dimension) => dimension === currentChunkContext.dimension,
        poweredRails,
        leverKeyOf,
        getMountedVehicleId: hostVehicle.mountedVehicleId.get,
        setMountedVehicleId: (id) => {
          hostVehicle.mountedVehicleId.set(id)
        },
        getVehicleControls: hostVehicle.vehicleControls.get,
        multiplayer,
        sendPortalUseCommand: enterPortal,
        isCreativeMode,
  }, failBoot)
  if (composed === undefined) return
  const { game, stages: { tickStages, frameStages } } = composed

  reportHostComposition(game, stageReport)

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
  const { hud, inventoryView, creativeView, craftingTableView, furnaceView, mountScreen, chestView, machineView, anvilView, enchantingView, crosshair, captionView, statusEffectsHud, swimmingHud, projectileHud } = createHostScreenViews({
    hudParent, inventoryParent, tradeParent, brewingParent, captionsParent,
    motion,
    onRespawn: () => deferToFrameBoundary(respawnPlayer),
    onSaveQuit: () => {
      if (startup.refuseUnsavedQuit()) return
      pauseMenu.hold()
      inventoryRuntime.stopPendingSaves()
      hostQuit.start()
    },
    onCloseScreen: () => deferToFrameBoundary(() => setInventoryOpen(false)),
    onPlaceRecipe: (operation) => deferToFrameBoundary(() => inventoryRuntime.placeRecipe(operation)),
    creativeActions: createCreativeInventoryActions({
      inventory: world.inventory,
      copyItemMetadata,
      deleteItemMetadata,
      getSelectedHotbarIndex: () => inventoryInteractionState.selectedHotbarIndex.get(),
      setSelectedHotbarIndex: (index) => inventoryInteractionState.selectedHotbarIndex.set(index),
      commit: (change) => deferToFrameBoundary(() => {
        Effect.runSync(change)
        markSessionDirty()
        renderPlayerUi()
      }),
    }),
    getLanguage: () => playerSettingsWrites.applied.language,
  })
  const heldToolScreen = createHeldToolScreenView(document, gameShell)
  let heldToolScale = 1
  let heldToolSensitivityScale = 1
  let heldUse: HeldUse = { dimension: Effect.runSync(playerApi.dimension), phase: 'up' }
  adapters.setReadFovScale(() => {
    canvas.setAttribute('data-fov-scale', String(heldToolScale))
    return heldToolScale * playerSettingsWrites.applied.fovDegrees / CAMERA_FOV_DEGREES
  })
  let heldToolView: HeldToolViewEncoded = { kind: 'none' }
  let interactionView: InteractionView = { heldItem: undefined, target: undefined }
  adapters.setReadHeldTool(() => ({
    // The held tool is drawn on the camera, so only the first-person view has a hand to hold it.
    view: perspective.current() === 'first' ? heldToolView : { kind: 'none' },
    spinRadians: hostFrame.ticksTotal.get() * FIXED_TICK_SECS,
    firstPerson: perspective.current() === 'first',
    interaction: interactionView,
  }))
  const refreshHeldTool = Effect.gen(function* () {
    const player = yield* world.player.snapshot
    const storage = yield* world.inventory.storageSnapshot
    const dimension = player.state.pose.feetPosition.dimension
    const heldSlotIndex = hostHeldSlotIndex(inventoryInteractionState.selectedHotbarIndex.get())
    const observation = heldSlotIndex === undefined ? Result.succeed({ kind: 'none' } as const) : yield* Effect.result(getHeldToolView({
      snapshot: Effect.succeed({
        inventorySlots: storage.inventory.slots, heldSlotIndex,
        player: { dimension, position: player.state.pose.feetPosition, yawRadians: player.state.pose.yawRadians },
        time: yield* time.snapshot,
        spyglass: yield* getSpyglassUse(gameplayState),
      }),
      getMap: (id) => mapService.get(id).pipe(Effect.provideService(WorldCommitCoordinator, hostWorldWrite.coordinator)),
      getWorldSpawn: getCompassSpawn,
    }))
    const presentation = heldToolPresentation(observation, dimension)
    const targeted = yield* targetedBlock()
    interactionView = {
      heldItem: heldSlotIndex === undefined ? undefined : storage.inventory.slots[heldSlotIndex]?.item,
      target: targeted === undefined ? undefined : interactionTargetOf(
        yield* Effect.fromResult(blockPositionOfPosition(targeted.position)),
        BlockId(targeted.block),
        inputState.miningProgress.get(),
      ),
    }
    heldToolView = presentation.render
    heldToolScale = presentation.fovScale
    heldToolSensitivityScale = presentation.sensitivityScale
    Result.getOrThrow(heldToolScreen.render(presentation.screen, playerSettingsWrites.applied.language))
    hudParent.hidden = heldToolHidesHud(presentation.screen)
    sessionOnboarding.hidden = hudParent.hidden
  })

  const { renderTradeUi, setTradeOpen, renderBrewingUi, setBrewingOpen, dispose: disposeWorkstations } = createHostWorkstations({
    tradeParent,
    brewingParent,
    getLanguage: () => playerSettingsWrites.applied.language,
    canvas,
    state: {
      tradeOpen: dialogs.tradeOpen,
      get activeVillagerId() { return activeVillagerId },
      set activeVillagerId(value) { activeVillagerId = value },
      get tradeStatus() { return tradeStatus },
      set tradeStatus(value) { tradeStatus = value },
      brewingOpen: dialogs.brewingOpen,
      get brewingStatus() { return brewingStatus },
      set brewingStatus(value) { brewingStatus = value },
      get activeBrewingStandAt() { return activeBrewingStandAt },
      set activeBrewingStandAt(value) { activeBrewingStandAt = value },
      get nextItemUseRequestId() { return nextItemUseRequestId },
      set nextItemUseRequestId(value) { nextItemUseRequestId = value },
      inventoryOpen: dialogs.inventoryOpen,
      get selectedHotbarIndex() { return inventoryInteractionState.selectedHotbarIndex.get() },
      get multiplayerHandshakeComplete() { return multiplayerHandshakeComplete },
    },
    isMultiplayer: () => multiplayer !== undefined,
    readVillagerTrades: () => Effect.runSync(snapshotGameplayVillagerTrades),
    readBrewing: () => Effect.runSync(snapshotGameplayBrewing),
    gameplayState,
    inventory: world.inventory,
    playerApi,
    deferToFrameBoundary,
    sendVillagerTradeCommand,
    requestBrewing,
    isBrewingOpenPending,
    setPendingBrewingUse: (requestId, pending) => { pendingItemUses.set(requestId, pending) },
    playerIsDead: () => playerIsDead(),
    setInventoryOpen: (open) => setInventoryOpen(open),
    renderCrosshair: () => renderCrosshair(),
    syncTouchControls: () => syncTouchControls(),
    renderPlayerUi: () => renderPlayerUi(),
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(disposeWorkstations)))

  const inventoryInteractionState = createHostInventoryInteractionState()
  let primaryAttackGestureConsumed = false
  const resetPrimaryAttackGesture = (): void => resetHostPrimaryAttack(
    inputState.miningProgress,
    mutableState(() => primaryAttackGestureConsumed, (value) => { primaryAttackGestureConsumed = value }),
  )
  const crosshairContext = createHostCrosshairContext({ crosshair, getPaused: () => paused, dialogs, input: inputState })
  const renderCrosshair = createCrosshairRenderer(
    crosshairContext,
    () => Effect.runSync(browserClock.monotonicSecs),
  )
  const storageFocusState = createHostStorageFocusState()
  const automaticSave = automaticSaveOf(__PERF_DEBUG__, search, hostSaveIndicator.automatic)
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
    getLanguage: () => playerSettingsWrites.applied.language,
    isOverlayOpen: gameplayOverlay.isOpen,
    inventoryPresentations: INVENTORY_PRESENTATIONS,
    inventoryView,
    creativeView,
    craftingTableView,
    furnaceView,
    mountScreen,
    chestView,
    machineView,
    containerMachineStatus,
    anvilView,
    enchantingView,
    inventoryService: world.inventory,
    recipeTable: adapters.sessionRecipes.table,
    worldInventory: world.inventory,
    inventoryStorageSnapshot: world.inventory.storageSnapshot,
    updatePlayerStorage,
    getPlayerPose: () => playerApi.pose,
    playEnchantCueAtPlayer,
    getPlayerDimension: () => playerApi.dimension,
    restorePlayerForDimension: (pose, dimension) => playerApi.restore(pose, dimension),
    respawnFeetPosition: () => respawnFeetPosition({
      random: Math.random,
      respawnLocation: hostSleep.respawnLocation,
      getDimension: getOrCreateDimensionChunkContext,
      initialSpawnPose,
      initialSpawnDimension,
    }),
    notify: notifications.push,
    getOrCreateDimensionChunkContext,
    readBlockAt: (position) => readHostBlockAt(currentChunkStore, position),
    readBlockWithStateAt: (position) => currentChunkStore.getBlockWithState(position),
    customNames,
    audio,
    getMultiplayer: () => multiplayer !== undefined,
    getPlayerHealthPoints: () => Effect.runSync(world.vitals.view).healthPoints,
    getSyncedPlayerHealthPoints: () => Effect.runSync(world.syncedVitals).healthPoints,
    getVitalsDamageSnapshot: () => Effect.runSync(world.vitals.snapshot),
    applyVitalsDamage: (damage) => { Effect.runSync(world.vitals.damage(damage)) },
    restoreVitalsDamage: (vitals) => { Effect.runSync(world.vitals.restore(vitals)) },
    getStatusEffects: () => Schema.decodeUnknownSync(ValidatedStatusEffectStateSchema)(
      Effect.runSync(snapshotStatusEffects(gameplayState, gameplayCommit)),
    ),
    setStatusEffects: (statusEffects) => { Effect.runSync(restoreStatusEffects(gameplayState, statusEffects, gameplayCommit)) },
    isCreativeMode,
    queuePlayerDamage: (amount, minimumHealthPoints) => queueHostPlayerDamage(
      mutableState(() => queuedPlayerDamages, (value) => { queuedPlayerDamages = value }),
      { amount, minimumHealthPoints },
      pumpPlayerDamage,
    ),
    handleLocalPlayerDeath: () => handleLocalPlayerDeath(),
    setSwimmingState: hostSwimming.swimmingState.set,
    resetSimState,
    getEntitiesForExplosion: () => Effect.runSync(world.entities.entities),
    setBlockEffect: (position, block) =>
      writeBlocksThroughPort(currentChunkContext.dimension, [{ position, block }]),
    writeBlocks: writeBlocksThroughPort,
    settleNetherPortals: (dimension, removed) =>
      settleNetherPortals(hostWorldWrite.coordinator, ownerIds.playerStorage, gameplayState.portalCandidates, dimension, removed),
    resolveExplosionEffects: (effects) => resolveHostExplosionEffects(ownerBacked.entityManager, effects),
    getActiveSeed: () => activeSeed,
    endPortalFrames,
    endPortalFrameKey,
    getEndPortalComplete: hostEnd.complete.get,
    setEndPortalComplete: hostEnd.complete.set,
    getExitPortalMaterialized: hostEnd.exitPortalMaterialized.get,
    drainEndPortalTravels: () => drainEndPortalTravels(gameplayState),
    getEyeOfEnderRuntimeState: hostEye.eyeOfEnderRuntimeState.get,
    setEyeOfEnderRuntimeState: hostEye.eyeOfEnderRuntimeState.set,
    getNextEyeOfEnderBreaks: () => nextEyeOfEnderBreaks,
    setNextEyeOfEnderBreaks: (breaks) => { nextEyeOfEnderBreaks = breaks },
    sendEndProgressCommand,
    alignActiveDimension: (dimension) => { alignActiveDimension(dimension) },
    queueEndAudio,
    getBowInteractionLocked: () => bowInteractionLocked(),
    getPaused: () => paused,
    touchLookState: inputState.touchLook,
    clearHeldInput: () => clearHostHeldInput(hostGamepad, inputApi),
    getSwimmingState: hostSwimming.swimmingState.get,
    getFishingSession: hostFishing.fishingSession.get,
    setFishingResultState: hostFishing.fishingResult.set,
    inventoryOpen: dialogs.inventoryOpen,
    getInventoryMode: () => inventoryMode,
    setInventoryMode: (mode) => { inventoryMode = mode },
    getActiveChestId: () => activeChestId,
    setActiveChestId: (id) => { activeChestId = id },
    setChestSelected: storageFocusState.chestSelected.set,
    setChestFocus: storageFocusState.chestFocus.set,
    setChestStatus: storageFocusState.chestStatus.set,
    setCloseChestOnFacilityIdle: (close) => { closeChestOnFacilityIdle = close },
    setInventoryFocus: inventoryInteractionState.inventoryFocus.set,
    setFurnaceFocus: storageFocusState.furnaceFocus.set,
    setFurnaceStatus: storageFocusState.furnaceStatus.set,
    getEquipmentActionStatus: inventoryInteractionState.equipmentActionStatus.get,
    setEquipmentActionStatus: inventoryInteractionState.equipmentActionStatus.set,
    getInventoryDragSource: inventoryInteractionState.inventoryDragSource.get,
    setInventoryDragSource: inventoryInteractionState.inventoryDragSource.set,
    getMultiplayerInventorySelection: () => multiplayerInventorySelection,
    setMultiplayerInventorySelection: (selection) => { multiplayerInventorySelection = selection },
    hasPendingCrafting: () => pendingCrafting !== null,
    sendInventoryCommand,
    requestCrafting,
    requestAnvil,
    requestEnchanting,
    getEnchantingTable,
    moveItemMetadata,
    equipmentMetadataKey,
    setEnchantmentSeed: (seed) => { enchantmentSeed = seed },
    getVitalsSnapshot: () => ({ totalExperience: Effect.runSync(world.vitals.snapshot).totalExperience }),
    getInventorySnapshot: () => world.inventory.snapshot,
    restoreVitalsAtExperience: (totalExperience) => restoreHostVitalsAtExperience(world.vitals, totalExperience),
    setAnvilName: (name) => { anvilName = name },
    setAnvilStatus: (status) => { anvilStatus = status },
    setEnchantingStatus: (status) => { enchantingStatus = status },
    getSelectedHotbarIndex: inventoryInteractionState.selectedHotbarIndex.get,
    renderHud: (storage, _durabilityBySlot) => renderHostHud({
      render: (viewModel) => hud.render(viewModel),
      getVitals: () => Effect.runSync(world.vitals.snapshot),
      getSelectedHotbarIndex: inventoryInteractionState.selectedHotbarIndex.get,
      getLanguage: () => playerSettingsWrites.applied.language,
      getPresentation: () => hostHudPresentation({
        dimension: currentChunkContext.dimension,
        time: Effect.runSync(time.snapshot),
        feetPosition: Effect.runSync(world.player.pose).feetPosition,
        effects: Effect.runSync(snapshotStatusEffects(gameplayState, gameplayCommit)).effects,
        vitals: Effect.runSync(world.vitals.snapshot),
        death: deathSummary === undefined ? undefined : { ...deathScreenFields(deathSummary, simulationElapsedSecs), ...lastDamageDetail },
      }),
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
    getChestSelected: storageFocusState.chestSelected.get,
    getChestFocus: storageFocusState.chestFocus.get,
    getChestStatus: storageFocusState.chestStatus.get,
    getFurnaceFocus: storageFocusState.furnaceFocus.get,
    getFurnaceStatus: storageFocusState.furnaceStatus.get,
    getInventoryFocus: inventoryInteractionState.inventoryFocus.get,
    getActiveChestContainer: (containerId) => Effect.runSync(world.inventory.containerSnapshot(containerId)),
    transferContainerItem: (request) => Effect.runSync(world.inventory.transferContainerItem(request)),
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
    tradeOpen: dialogs.tradeOpen,
    closeBrewing: () => setBrewingOpen(false),
    brewingOpen: dialogs.brewingOpen,
    resetPrimaryAttackGesture,
    clearMultiplayerInventorySelection: () => { multiplayerInventorySelection = null },
    markSessionDirty: () => markSessionDirty(),
    getDirtyGeneration: hostSave.dirtyGeneration.get,
    setDirtyGeneration: hostSave.dirtyGeneration.set,
    getSavedGeneration: hostSave.savedGeneration.get,
    getDebounceTimer: hostSave.debounceTimer.get,
    setDebounceTimer: hostSave.debounceTimer.set,
    scheduleDebounce: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearDebounce: (timer) => window.clearTimeout(timer),
    saveSession: () => hostSaveIndicator.request(
      saveHold === undefined ? () => saveCoordinator.requestSave() : async () => { await saveHold.wait(); await saveCoordinator.requestSave() },
      savingSuspended,
    ),
    ...(t1History === undefined ? {} : { saveHistory: t1History }),
    automaticSave,
    saveDebounceMs: SAVE_DEBOUNCE_MS,
    renderCrosshair: () => renderCrosshair(),
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(inventoryRuntime.stopPendingSaves)))
  if (multiplayer === undefined && !inventoryRuntime.restoreWorkstationItems(loadedSessionState?.workstationItems)) {
    failBoot('workstation items could not be restored')
    return
  }
  if (multiplayer === undefined) snapshotWorkstationItems = inventoryRuntime.snapshotWorkstationItems
  const {
    inventoryInteraction,
    setInventoryOpen,
    projectedInventoryEnchantedItem,
    swapHoveredWithHotbar,
    takeHoveredItem,
    slotCommandSettled,
    takeOverflow,
    inventoryMeleeDamage,
    playerIsDead,
    resetTouchInput,
    syncTouchControls,
    presentSwimmingState,
    setFishingResult,
    targetedBlock,
    bucketTargetedBlock,
    fishingEnvironmentAt,
    applyEndPortalTravels,
    useEndFeature,
    installInventoryListeners,
    applyPlayerDamage,
    applyWorldExplosion,
  } = inventoryRuntime
  const renderPlayerUi = inventoryRuntime.renderPlayerUi
  let deathDropDimension: SessionState['dimension'] | undefined =
    restoredWorkstations?.deathDropDimension
  // Held for this page only: a reload drops the marker, not the dropped items.
  let deathSite: DeathSite | undefined
  const deathMarkerView = createDeathMarkerView(document, hudParent)
  const refreshDeathMarker = Effect.gen(function* () {
    deathSite = followDeathDropMerges(deathSite, yield* drainDroppedItemMergeEvents(gameplayState))
    const player = yield* world.player.snapshot
    const vitals = yield* world.vitals.snapshot
    const entities = yield* ownerBacked.entityManager.entities
    deathMarkerView.render(deathMarkerFor(deathSite, {
      dimension: player.state.pose.feetPosition.dimension,
      position: player.state.pose.feetPosition,
      yawRadians: player.state.pose.yawRadians,
      alive: vitals.healthPoints > 0,
    }, new Set(entities.map((entity) => String(entity.id)))), playerSettingsWrites.applied.language)
  })

  const goalTrackerView = createGoalTrackerView(document, hudParent)
  let renderedGoal: string | undefined
  const refreshGoalPanel = Effect.gen(function* () {
    const storage = yield* world.inventory.storageSnapshot
    const views = yield* Effect.forEach(GOAL_CATALOG, ({ id }) => getGoalProgressView(gameplayState, id))
    if (multiplayer === undefined) {
      yield* achievements.observe({
        heldItems: new Set([...storage.inventory.slots, ...Object.values(storage.equipment.slots)].flatMap((stack) => stack ? [stack.item] : [])),
        completedStages: new Set(views.flatMap((view) => view.completed)),
      }).pipe(Effect.orDie)
    }
    if (multiplayer === undefined || multiplayerClientApi.serverVitalsApplied()) yield* levelUps.observe((yield* world.vitals.view).experienceLevel)
    const language = playerSettingsWrites.applied.language
    const model = goalPanelModel(
      (goal) => views.find((view) => view.goal === goal)?.completed ?? [],
      {
        itemHeld: (item) => storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0),
        portalEyes: endPortalFrames.size === 0 ? undefined : [...endPortalFrames.values()].filter((frame) => frame.eye).length,
      },
      language,
    )
    // The view rebuilds its DOM on every render, so render only when what it shows changes.
    const next = JSON.stringify([language, model])
    if (next === renderedGoal) return
    renderedGoal = next
    goalTrackerView.render(model, language)
  })

  const handleLocalPlayerDeath = (): void => {
    if (multiplayer === undefined) Effect.runSync(statistics.recordDeath().pipe(Effect.orDie))
    handleLocalPlayerDeathUi({
      closeInventory: () => setInventoryOpen(false),
      recordDeathSite: (site) => { deathSite = site },
      getExperienceLevel: () => Effect.runSync(world.vitals.view).experienceLevel,
      recordDeathSummary: (summary) => { deathSummary = { ...summary, diedAtSecs: simulationElapsedSecs } },
      getPlayerPosition: () => Effect.runSync(world.player.pose).feetPosition,
      getStorageSnapshot: () => Effect.runSync(world.inventory.storageSnapshot),
      customNames,
      getGameplayTick: () => Effect.runSync(Ref.get(gameplayState.tickCount)),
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
  }

  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(installInventoryListeners())))

  const respawnPlayer = createHostRespawn({
    random: Math.random,
    resetPrimaryAttackGesture,
    resetBowUse,
    projectile: hostProjectile.projectileRuntimeState,
    eyeOfEnder: hostEye.eyeOfEnderRuntimeState,
    mountedVehicleId: hostVehicle.mountedVehicleId,
    vehicleById,
    vehicleService,
    localVehicleOccupant,
    fishingSession: hostFishing.fishingSession,
    fishingWater: hostFishing.fishingWater,
    setFishingResult,
    swimmingState: hostSwimming.swimmingState,
    presentSwimmingState,
    isMultiplayer: () => multiplayer !== undefined,
    sendRespawn: () => { sendVitalsCommand('respawn') },
    gameplayState,
    observedMobDrops,
    respawnLocation: hostSleep.respawnLocation,
    getDimension: getOrCreateDimensionChunkContext,
    sleepState: hostSleep.sleepRuntimeState,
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
  installMarkSessionDirty(runtimeMarkSessionDirty)
  if (multiplayer === undefined && (loadedSessionState?.workstationItems?.length ?? 0) > 0) markSessionDirty()

  const settingsView = installHostSettings({
    document,
    settingsRoot,
    shouldRender: captureFreeze.shouldRender,
    settingsWrites,
    runStorage,
    storageContext,
    audio,
    inputApi,
    setMotion: (next) => { motion = next; hud.setMotion(next); crosshair.setMotion(next); captionView.setMotion(next) },
    applyGraphics: adapters.graphicsQuality.apply,
    getPlayerSettingsWrites: () => playerSettingsWrites,
    setPlayerSettingsWrites: (writes) => { playerSettingsWrites = writes },
    renderOnboarding: () => { renderHostOnboarding(onboarding); onboardingGuide.render() },
    getPauseMenu: () => pauseMenu,
  })

  const flushHold = __SCREENS_DEBUG__ ? createScreensFlushHold() : undefined
  const pauseMenu = installPlayerPauseMenu({
    pointer,
    deferToFrameBoundary,
    document,
    parent: pauseRoot,
    canvas,
    gameShell: gameShellFocus,
    settingsView,
    getPlayerSettings: () => playerSettingsWrites.applied,
    getPaused: () => paused,
    setPaused: (next) => {
      if (next && !paused) onboardingGuide.pauseRequested()
      setHostPaused(next, (value) => { paused = value }, music)
    },
    overlay: gameplayOverlay,
    brewingOpen: dialogs.brewingOpen,
    closeBrewing: () => setBrewingOpen(false),
    tradeOpen: dialogs.tradeOpen,
    closeTrade: () => setTradeOpen(false),
    inventoryOpen: dialogs.inventoryOpen,
    closeInventory: () => setInventoryOpen(false),
    resetPrimaryAttackGesture,
    resetBowUse,
    renderCrosshair: () => renderCrosshair(),
    syncTouchControls,
    quit: hostQuit,
    refuseUnsavedQuit: startup.refuseUnsavedQuit,
    // Runs in the pointerlockchange listener, possibly while a frame holds the commit permit.
    canPause: () => Effect.runSync(world.syncedVitals).healthPoints > 0,
    clearGameplayInput: () => clearHostPauseInput(
      inputApi,
      hostGamepad,
      inputState.nativeInputQueue,
      inputState.touchLook,
    ),
    onFailure: (failure) => console.error('[mc-compose] pause menu failed', failure),
  })
  reportHostBootNotices(settingsView, pauseMenu, adapters.playerSettingsLoadFailure, adapters.sessionOpenNotice, adapters.sessionRecipes.notice)

  // -------------------------------------------------------------------------
  // 5. QA surface
  // -------------------------------------------------------------------------

  const playerSessionRuntime = createPlayerSessionRuntime({
    getCurrentDimension: () => currentChunkContext.dimension,
    getLocalEntities: () => Effect.runSync(world.entities.snapshot).entities,
    getAuthoritativeEntities: () => [...multiplayerEntities.entries()],
    getProjectileEntities: () => [
      ...projectileRenderDescriptors(hostProjectile.projectileRuntimeState.get(), currentChunkContext.dimension),
      ...Effect.runSync(Effect.all([
        mobProjectileRenderDescriptors(hostWorldWrite.coordinator, currentChunkContext.dimension),
        litTntRenderDescriptors(hostWorldWrite.coordinator, currentChunkContext.dimension),
      ])).flat(),
    ],
    getExperienceOrbEntities: () => Effect.runSync(experienceOrbRenderDescriptors(hostWorldWrite.coordinator, currentChunkContext.dimension)),
    getEyeOfEnderEntities: () => eyeOfEnderRenderDescriptors(hostEye.eyeOfEnderRuntimeState.get(), currentChunkContext.dimension),
    getWitherEntities: () => witherRenderDescriptors(hostWither.runtime.get(), currentChunkContext.dimension),
    getEndCrystalEntities: () => Effect.runSync(endCrystalRenderDescriptors(hostWorldWrite.coordinator, currentChunkContext.dimension)),
    getRemotePlayers: () => [...(multiplayer?.players.entries() ?? [])],
    getVillagerResidents: () => [...villagerResidents.values()],
    isCurrentChunkLoaded: (position) => isHostChunkLoaded(currentChunkContext, position),
    readLight: (cell) => currentChunkContext.chunkStore.getLight(cell),
    getEndDragonPhase: () => endDragonSnapshot().phase,
    getEndDragonPosition: endDragonPosition,
    getVehicles: vehicleList,
    syncEntities: (entities) => worldRenderer.syncEntities(entities),
  })
  const { syncRenderedEntities, nearestVillagerForTrade } = playerSessionRuntime

  let stopBrowserPreview: (() => Promise<void>) | undefined
  const qaTeardown = createHostQaTeardown(earlyQa)
  const qaBoundary = createHostQaFrameBoundary(frameBoundary, failBoot, () => { void stopBrowserPreview?.() })
  let travelFreezeDestination: 'overworld' | 'nether' | 'end' | undefined
  // loadingHold, flushHold and saveHold exist exactly when __SCREENS_DEBUG__ is set, so the debug namespaces need no separate flag check.
  const debugDeps = loadingHold === undefined || flushHold === undefined || saveHold === undefined ? undefined : {
    enabled: true, world, time, loadingHold, flushHold, saveHold,
    setPointerState: pointer.force,
    freeze: captureFreeze.freeze,
    armTravelFreeze: (destination: 'overworld' | 'nether' | 'end') => { travelFreezeDestination = destination },
    unfreeze: captureFreeze.unfreeze,
    getSwimmingState: hostSwimming.swimmingState.get,
    setSwimmingState: hostSwimming.swimmingState.set,
    atFrameBoundaryEffect: qaBoundary.atFrameBoundaryEffect,
    markSessionDirty: () => markSessionDirty(), renderPlayerUi,
    setLanguage: (language: 'ja' | 'en') => {
      // Applied, not saved: everything the host formats reads the applied language.
      playerSettingsWrites = { ...playerSettingsWrites, applied: { ...playerSettingsWrites.applied, language } }
      applyDisplaySettings(document, playerSettingsWrites.applied)
      renderPlayerUi()
      onboardingGuide.render()
      hostSaveIndicator.relabel(language)
      // The frame loop does not reach the notifications while the frame is frozen.
      notifications.relabel()
      const dismountKey = playerSettingsWrites.applied.bindings['sneak']
      crosshairFeedback.relabel(dismountKey === undefined ? undefined : keyDisplayName(KeyCode(dismountKey), language))
      debugOverlay.showTarget(debugObservation === undefined ? undefined : debugTarget({ ...debugObservation, language }))
    },
  }
  const screensDebug = debugDeps === undefined ? [] : makeScreensDebugNamespaces(debugDeps)
  const debug = debugDeps === undefined ? [] : makeDebugNamespaces({ ...debugDeps, chunkStore: currentChunkStore, gameplayState, commit: gameplayCommit, markRedstoneDirty: () => { hostRedstone.redstoneDirty.set(true) } })
  const perf = makePerfNamespace(performance as Performance & { readonly memory?: { readonly usedJSHeapSize: number } }, {
    frameStatistics: worldRenderer.frameStatistics,
    pose: world.player.pose,
    distance: () => playerSettingsWrites.applied.renderDistance ?? STREAM_RADIUS_CHUNKS,
    attachment: () => currentChunkContext.renderAttachment,
  }, gpuFrameTimer.observe, adapters)
  const perfDebug = __PERF_DEBUG__ ? makePerfDebugNamespace({ world, atFrameBoundaryEffect: qaBoundary.atFrameBoundaryEffect, resetSimState, markSessionDirty: () => markSessionDirty(), saveCoordinator, dimensionContext: (dimension) => dimensionContexts.get(dimension) }) : []
  const hostFrame = createHostFrameState()
  const firstView = createFirstView({
    dimension: () => currentChunkContext.dimension,
    residentChunks: () => Effect.runSync(currentChunkContext.worldgenChunkStore.loadedCoords).length,
    framesDrawn: hostFrame.framesTotal.get,
    chunksPerFrame: MAX_CHUNK_UPDATES_PER_FRAME,
    initiallyMeshed: initialMeshResult === 'complete' && currentChunkContext === initialMeshContext,
  })
  // Read before the first frame, while the restored clock still shows the moment the world is ready.
  const spawnAllowedAtSecs = secondsUntilHostileSpawns(Effect.runSync(time.timeOfDay), Effect.runSync(time.dayLengthSecs))
  const qaInstalled = installPlayerQaSurface({
    render: {
      weather,
      getLightingSnapshot: () => currentChunkContext.lightingSnapshot(),
    },
    makeQaBridge: (namespaces) => createHostQaBridge(game.modules, [...namespaces, ...screensDebug, ...debug, ...perf, ...perfDebug, ...makeRedstoneNamespace({
      redstoneRuntime,
      dimension: Effect.map(world.player.dimension, (dimension) => dimensionIds[dimension]),
      atFrameBoundaryEffect: qaBoundary.atFrameBoundaryEffect,
    }), ...makeHitFeedbackNamespace(hitFeedback.snapshot)]),
    ui: { visibleText: () => readVisibleText(document.body) },
    gameplay: {
      spawnAllowedAtSecs,
      commit: gameplayCommit,
      targetingEntitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      brewingService: gameplayBrewingService,
      world,
      updatePlayerStorage,
      worldRenderer,
      gameplayState,
      shieldSnapshot: () => {
        const state = Effect.runSync(Effect.all({
          blocking: Ref.get(gameplayState.shieldBlocking),
          useHeld: Ref.get(gameplayState.useRaisedShield),
          tick: Ref.get(gameplayState.tickCount),
        }))
        return { raised: state.blocking !== null, useHeld: state.useHeld, raisedAt: state.blocking?.raisedAt ?? null, tick: state.tick }
      },
      simState,
      playerApi,
      currentChunkStore,
      weather,
      vehicleService,
      saveCoordinator,
      multiplayer,
      customNames,
      villagerResidents,
      endPortalFrames,
      portalStates,
      leverStates,
      poweredRails,
      redstoneLampTransitionLog,
      pressurePlateObservation,
      pressurePlateOccupancy,
      pendingItemUses,
      pendingBlockUses,
      observedMobDrops,
      inventoryInteraction,
      redstoneRuntime,
      time,
      sessionMetadata,
      isCreativeMode,
      portalLandingSearchBlocks: PORTAL_LANDING_SEARCH_BLOCKS,
      canvas,
      respawnPlayer,
      restoreAtInitialSpawn: () => {
        if (currentChunkContext.dimension === initialSpawnDimension) {
          Effect.runSync(streamAround(currentChunkContext, initialSpawnPose.feetPosition.x, initialSpawnPose.feetPosition.z))
        }
        Effect.runSync(playerApi.restore(initialSpawnPose, initialSpawnDimension))
      },
      resetSimState,
      alignActiveDimension,
      markSessionDirty: () => markSessionDirty(),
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
      endCrystalsRemaining: () => Effect.runSync(standingEndCrystals(hostWorldWrite.coordinator)).length,
      endDragonPosition,
      vehicleList,
      nearestVillagerForTrade,
      survivalHunger: gameplayState.survivalHunger,
      difficulty: hostDifficulty.difficulty,
      setTradeOpen,
      setBrewingOpen,
      setInventoryOpen,
      setFishingResult,
      deleteItemMetadata,
      getActiveSeed: () => activeSeed,
      observeTerrain: () => observeHostTerrain(currentChunkStore, activeSeed),
      getCurrentChunkContext: () => currentChunkContext,
      getSelectedHotbarIndex: inventoryInteractionState.selectedHotbarIndex.get,
      setSelectedHotbarIndex: inventoryInteractionState.selectedHotbarIndex.set,
      setInventoryFocus: inventoryInteractionState.inventoryFocus.set,
      getNextBlockUseRequestId: () => nextBlockUseRequestId,
      setNextBlockUseRequestId: (id) => { nextBlockUseRequestId = id },
      getNextItemUseRequestId: () => nextItemUseRequestId,
      setNextItemUseRequestId: (id) => { nextItemUseRequestId = id },
      getLastObservedItemUse: () => lastObservedItemUse,
      setLastObservedItemUse: (result) => { lastObservedItemUse = result },
      setRedstoneDirty: hostRedstone.redstoneDirty.set,
      setFishingSession: hostFishing.fishingSession.set,
      setFishingWater: hostFishing.fishingWater.set,
      getSwimmingState: hostSwimming.swimmingState.get,
      setSwimmingState: hostSwimming.swimmingState.set,
      setNextEyeOfEnderBreaks: (breaks) => { nextEyeOfEnderBreaks = breaks },
      setEnchantmentSeed: (seed) => { enchantmentSeed = seed },
      getEndPortalComplete: hostEnd.complete.get,
      setEndPortalComplete: hostEnd.complete.set,
      getExitPortalMaterialized: hostEnd.exitPortalMaterialized.get,
      getDragonEggRewarded: hostEnd.dragonEggRewarded.get,
      getProjectileRuntimeState: hostProjectile.projectileRuntimeState.get,
      getEyeOfEnderRuntimeState: hostEye.eyeOfEnderRuntimeState.get,
      getWitherRuntimeState: hostWither.runtime.get,
      getEnvironmentalContactDamageState: () => environmentalContactDamageState,
      getSimulationElapsedSecs: () => simulationElapsedSecs,
      getDrawnFrames: hostFrame.framesTotal.get,
      inventoryOpen: dialogs.inventoryOpen,
      getInventoryMode: () => inventoryMode,
      tradeOpen: dialogs.tradeOpen,
      getActiveVillagerId: () => activeVillagerId,
      getTradeStatus: () => tradeStatus,
      getChestStatus: storageFocusState.chestStatus.get,
      getActiveChestId: () => activeChestId,
      getChestFocus: storageFocusState.chestFocus.get,
      getChestSelected: storageFocusState.chestSelected.get,
      getMultiplayerHandshakeComplete: () => multiplayerHandshakeComplete,
    },
    persistence: {
      requestFlush,
      ...(t1History === undefined ? {} : { t1History: t1History.snapshot }),
    },
    audio: {
      audio,
      audioBackend: adapters.audioBackend,
      browserClock,
      musicScene: hostFrame.musicScene,
    },
    lifecycle: {
      ...qaTeardown.lifecycle,
      getPointerState: pointer.get,
      getProcessedFrames: hostFrame.processedFrames.get,
      getAppliedMovement: hostFrame.appliedMovement.get,
      getStopBrowserPreview: () => stopBrowserPreview,
      ...qaBoundary,
    },
  }, failBoot)
  if (!qaInstalled) return
  const { disposeMultiplayer, disposeRuntime } = installPlayerLifecycle({
    document,
    window,
    autosaveIntervalMs: AUTOSAVE_INTERVAL_MS,
    requestBackgroundFlush: () => { if (!closingSession) requestBackgroundFlush() },
    requestAutomaticFlush: () => { if (!closingSession) automaticSave(() => requestBackgroundFlush('periodic')) },
    writeJournal: saveCoordinator.writeJournal,
    hasUnsavedChanges: () => hostSave.dirtyGeneration.get() > hostSave.savedGeneration.get(),
    resetTouchInput,
    getStopBrowserPreview: () => stopBrowserPreview,
    closeFrameBoundary: frameBoundary.close,
    hasMultiplayer: () => multiplayer !== undefined,
    leaveMultiplayer: () => { void disconnectMultiplayer() },
    pauseMenu,
    settingsView,
    disposeQaSurface: qaTeardown.dispose,
    disposeFeedback: () => {
      Effect.runSync(hitFeedback.dispose)
      crosshairFeedback.dispose()
    },
    registerHotDispose: createHostHotDispose((import.meta as ImportMeta & {
      readonly hot?: { readonly dispose: (handler: () => void) => void }
    }).hot),
  })
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => { disposeMultiplayer(); disposeRuntime() })))

  // -------------------------------------------------------------------------
  // 6. The frame
  // -------------------------------------------------------------------------

  // The tick body's `runFrame` runs the tick stages only; `runFrameStages`
  // runs the presentation stages once per render frame.
  let onboardingInput = { moving: false, mining: false }
  const { runFrame, readNow } = createPlayerFramePreparation({
    makeRunFrame: () => runHostStages(tickStages, stageTimings),
    readNow: () => Effect.runSync(browserClock.monotonicSecs),
  })

  const runFrameStages = runHostStages(frameStages, stageTimings)
  const fixedStep = Effect.runSync(makeFixedStepFrameLoop())
  hostLoading.onStart((event) => {
    gameShellFocus.sync()
    markHostRunning(document.body)
    saveCoordinator.startJournal()
    onboardingGuide.start()
    if (multiplayer === undefined) worldVisit.begin({ metadata: hostDifficulty.sessionMetadata(), savedBefore: loadedSessionState !== undefined, storage: storageContext })
    if (!event.isTrusted) return
    canvas.focus({ preventScroll: true })
    adapters.enterGame(event)
  })

  const tick = (() => {
    const h5aTickContext: H5aTickContext = {
      firstFrameSecs: FIRST_FRAME_SECS,
      // Every tick advances the simulation by exactly one 20 Hz tick.
      clampDelta: () => FIXED_TICK_SECS,
      inputApi,
      state: {
        ...createH5aOwnedState({
          input: inputState, dialogs, frame: hostFrame, redstone: hostRedstone, inventory: inventoryInteractionState,
          vehicle: hostVehicle, swimming: hostSwimming, fishing: hostFishing,
        }),
        simulationElapsedSecs: mutableState(() => simulationElapsedSecs, (value) => { simulationElapsedSecs = value }),
        multiplayerHandshakeComplete: mutableState(() => multiplayerHandshakeComplete, (value) => { multiplayerHandshakeComplete = value }),
        multiplayerClosed: mutableState(() => multiplayerClosed, (value) => { multiplayerClosed = value }),
        lastPlayerMoveSent: mutableState(() => lastPlayerMoveSent, (value) => { lastPlayerMoveSent = value }),
        lastPlayerMoveSentAt: mutableState(() => lastPlayerMoveSentAt, (value) => { lastPlayerMoveSentAt = value }),
        nextItemUseRequestId: mutableState(() => nextItemUseRequestId, (value) => { nextItemUseRequestId = value }),
      },
      touchLook: { consume: consumeTouchLook },
      handlePauseRequest: pauseMenu.handleEscape,
      overlayOpen: gameplayOverlay.isOpen,
      openChatIfRequested: (frameInput) => {
        if (Effect.runSync(inputApi.wasActionJustTriggered('openChat', frameInput))) netOverlay.openChat()
      },
      travelling: () => sessionOverlays.travel.pending() !== undefined,
      renderCrosshair,
      pointerLock: {
        isLockedToCanvas: () => document.pointerLockElement === canvas,
        exit: () => document.exitPointerLock(),
      },
      paused: () => paused || hostLoading.startPending(),
      multiplayer,
      syncRedstoneSnapshot: () => Effect.runSync(syncRedstoneSnapshot(currentChunkContext)),
      refreshWatchedParts: () => Effect.runSync(redstoneContainerRuntime.refreshWatchedParts(currentChunkContext)),
      currentChunkContext: () => currentChunkContext,
      world,
      entityManager: ownerBacked.entityManager,
      isCreativeMode,
      survivalHunger: gameplayState.survivalHunger,
      playerIsDead,
      handleLocalPlayerDeath,
      markSessionDirty: (change) => markSessionDirty(change),
      syncTouchControls,
      setInventoryOpen,
      setBrewingOpen,
      canvas,
      bowInteractionLocked,
      selectedHotbarAfterInput,
      wrapHotbarSelection,
      sendInventorySelection,
      swapHoveredWithHotbar,
      resetPrimaryAttackGesture,
      consumeNativeInput,
      playerSettings: () => ({ ...playerSettingsWrites.applied, sensitivity: playerSettingsWrites.applied.sensitivity * heldToolSensitivityScale }),
      lookSensitivity: LOOK_SENSITIVITY,
      playerApi,
      simState,
      currentChunkStore,
      blockPosition: (x, y, z) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
      eyeLevelOffset: EYE_LEVEL_OFFSET,
      blockTypeOfId,
      mountedVehicleId: hostVehicle.mountedVehicleId.get,
      vehicleById,
      networkVehicle: networkVehicles.ridden,
      advanceSwimming: advancePlayerSwimmingRuntime,
      presentSwimmingState,
      simPhysicsConfig,
      sprintSpeedMPerSec: SPRINT_SPEED_M_PER_S,
      observeSprintDenied: (denied) => { sprintDenied = denied },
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
      pendingFurnaceExperience,
      notify: notifications.push,
      state: {
        ...createH5bOwnedState({ input: inputState, wither: hostWither, dragon: hostDragon, projectile: hostProjectile, eye: hostEye }),
        blockBreakCounters: mutableState(() => blockBreakCounters, (value) => {
          const mined = value.completed - blockBreakCounters.completed
          if (multiplayer === undefined && mined > 0) Effect.runSync(statistics.record('blocks.mined', mined).pipe(Effect.orDie))
          blockBreakCounters = value
        }),
        environmentalContactDamageState: mutableState(
          () => environmentalContactDamageState,
          (value) => { environmentalContactDamageState = value },
        ),
        voidDamageState: mutableState(() => voidDamageState, (value) => { voidDamageState = value }),
        suffocationDamageState: mutableState(() => suffocationDamageState, (value) => { suffocationDamageState = value }),
        bowUseState: mutableState(() => bowUseState, (value) => { bowUseState = value }),
        bowFeedbackActive: mutableState(() => bowFeedbackActive, (value) => { bowFeedbackActive = value }),
        footstepRuntimeState: mutableState(() => footstepRuntimeState, (value) => { footstepRuntimeState = value }),
        nextMeleeAttackRequestId: mutableState(() => nextMeleeAttackRequestId, (value) => { nextMeleeAttackRequestId = value }),
        lastDamageDetail: mutableState(() => lastDamageDetail, (value) => { lastDamageDetail = value }),
        primaryAttackGestureConsumed: mutableState(
          () => primaryAttackGestureConsumed,
          (value) => { primaryAttackGestureConsumed = value },
        ),
        activeChestId: mutableState(() => activeChestId, (value) => { activeChestId = value }),
        activeFurnaceKey: mutableState(() => activeFurnaceKey, (value) => { activeFurnaceKey = value }),
        tradeStatus: mutableState(() => tradeStatus, (value) => { tradeStatus = value }),
      },
      ...h5bCombatOperations,
      ...h5bMiningAndInventoryOperations,
      inventoryMode: () => inventoryMode,
      activeVillagerId: () => activeVillagerId,
      sendVitalsCommand,
      multiplayerEntities,
      pickupRetryTicks,
      dimensionContexts,
      pendingBlockBreakConfirmations,
      pendingMiningToolDamage,
      customNames,
      containerIdAt,
      furnaceKeyOf,
      renderPlayerUi,
      renderTradeUi,
      enqueueMultiplayerPlayerMove,
      sendEntityCommand,
      sendItemThrow,
      applyPortalTravels,
      applyEndPortalTravels,
      applyPlayerDamage,
      alignActiveDimension,
      resetSimState,
      isStandingOnCell,
      pressurePlateOccupancy,
      environmentalContactsForPose,
      eyeBlocksForPose,
      isGameplayBlockSolid,
      applyWorldExplosion,
      resetBowUse,
      projectileHud,
      projectedInventoryEnchantedItem,
      takeHoveredItem,
      takeOverflow,
      witherRevision: hostWither.revision.get,
      enderDragonRevision: hostDragon.revision.get,
      endDragonPosition,
      inventoryMeleeDamage,
      requestIdFor,
      audio,
      hitFeedback,
      pendingItemUses: {
        set: (requestId, pending) => { pendingItemUses.set(requestId, pending) },
      },
      vehicleList,
      vehicleService,
      spawnDroppedItems,
    }
    const hostPickBlock = createHostPickBlock({
      gameplayState,
      mode: isCreativeMode ? 'creative' : 'survival',
      targetedBlock,
      blockTypeOfId,
      slots: world.inventory.snapshot.pipe(Effect.map((inventory) => inventory.slots), Effect.orDie),
      selectedHotbarIndex: () => inventoryInteractionState.selectedHotbarIndex.get(),
      selectHotbarIndex: (index) => inventoryInteractionState.selectedHotbarIndex.set(index),
      metadata: { moveItemMetadata, deleteItemMetadata },
      onPicked: () => {
        markSessionDirty()
        renderPlayerUi()
      },
    })
    const hostHeldItemUse = createHostHeldItemUse({
      gameplayState,
      mode: isCreativeMode ? 'creative' : 'survival',
      store: currentChunkStore,
      targeting: h5aTickContext.targeting,
      entities: ownerBacked.entityManager.entities,
      slots: world.inventory.snapshot.pipe(Effect.map((inventory) => inventory.slots), Effect.orDie),
      deleteItemMetadata,
      startEating: (slotIndex, item) => { eating = startEating(slotIndex, item) },
      onApplied: () => {
        markSessionDirty()
        renderPlayerUi()
      },
    })
    const h5cTickContext: H5cTickContext = {
      h5a: h5aTickContext,
      h5b: h5bTickContext,
      state: {
        ...createH5cOwnedState({ frame: hostFrame, fishing: hostFishing, vehicle: hostVehicle, sleep: hostSleep, end: hostEnd }),
        activeBrewingStandAt: mutableState(() => activeBrewingStandAt, (value) => { activeBrewingStandAt = value }),
        brewingStatus: mutableState(() => brewingStatus, (value) => { brewingStatus = value }),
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
        nextMobDropId: mutableState(() => nextMobDropId, (value) => { nextMobDropId = value }),
        mobDeathMemory: mutableState(() => mobDeathMemory, (value) => { mobDeathMemory = value }),
        lastObservedItemUse: mutableState(() => lastObservedItemUse, (value) => { lastObservedItemUse = value }),
        eating: mutableState(() => eating, (value) => { eating = value }),
        useSpent: mutableState(() => useSpent, (value) => { useSpent = value }),
      },
      services: {
        nearestVillagerForTrade,
        setTradeOpen,
        setInventoryOpen: (open, mode, at) => {
          if (open && mode === 'enchanting' && at !== undefined) {
            activeEnchantingTable = { at: blockPosition(BlockAxis(Math.floor(at.x)), BlockAxis(Math.floor(at.y)), BlockAxis(Math.floor(at.z))), dimension: currentChunkContext.dimension }
          } else activeEnchantingTable = undefined
          setInventoryOpen(open, mode)
        },
        pickBlock: hostPickBlock,
        heldItemUse: hostHeldItemUse,
        targetedBlock,
        bucketTargetedBlock,
        fishingEnvironmentAt,
        networkFishingPhase: () => networkFishingState.phase,
        playerSettings: () => playerSettingsWrites.applied,
        vehicleService,
        vehicleList,
        networkVehicles,
        touchAvailable,
        localVehicleOccupant,
        replaceVehicle,
        multiplayerClient: {
          sendVitalsCommand,
          sendPortalUseCommand: enterPortal,
          sendToggleLeverCommand,
          sendEntityCommand,
          sendFacilityCommand,
          requestBrewing,
        },
        endPortalComplete: hostEnd.complete.get,
        useEndFeature,
        renderBrewingUi,
        brewingService: gameplayBrewingService,
        brewingStands,
        time,
        weather,
        redstoneContainerRuntime: {
          syncRedstoneSnapshot,
          refreshWatchedParts: redstoneContainerRuntime.refreshWatchedParts,
          containerIdForStorageBlock,
          applyHopperTransfer,
          observeHopper,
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
        overlays: sessionOverlays,
        recordPlayTick: () => Effect.runSync(statistics.recordTick().pipe(Effect.orDie)),
        showFirstEnding: () => {
          if (endingSeen) return
          endingSeen = true
          markSessionDirty()
          sessionOverlays.ending.show(Effect.runSync(statistics.summary))
        },
        endDragonSnapshot,
        adapters: { ...adapters, placementAudio },
        fpsValue,
        captionView,
        observedMobDrops,
        pendingItemUses,
        pendingBlockUses,
        pendingBlockPlacements,
        leverStates,
        poweredRails,
        redstoneLampTransitionLog,
        ...(t1History === undefined ? {} : { recordT1Redstone: t1History.redstoneTransition }),
        pressurePlateObservation,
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
      isFrozen: captureFreeze.isFrozen,
      freezeTravel: (destination) => {
        if (destination !== travelFreezeDestination) return false
        travelFreezeDestination = undefined
        captureFreeze.freeze()
        return true
      },
      beginStageTimings: stageTimings.beginFrame,
      timings: stageTimings,
      renderLoading: () => renderLoading(firstView),
      renderSaveIndicator: (now) => {
        hostSaveIndicator.render(now)
        notifications.update(multiplayerHandshakeComplete)
        notSavingBadge.render(storage.kind === 'memory', playerSettingsWrites.applied.language)
        const pose = Effect.runSync(playerApi.pose)
        onboardingGuide.sample({
          nowSecs: now,
          position: pose.feetPosition,
          yaw: pose.yawRadians,
          pitch: pose.pitchRadians,
          moving: onboardingInput.moving,
          mining: onboardingInput.mining,
          inventoryOpen: dialogs.inventoryOpen.get(),
          paused,
          gamepad: hostGamepad.connected(),
        })
      },
      renderNetwork,
      pollGamepad: hostGamepad.poll,
      input: inputApi,
      fixedStep,
      previousFrameSecs: hostFrame.previousFrameSecs,
      ticksTotal: hostFrame.ticksTotal,
      processedFrames: hostFrame.processedFrames,
      appliedMovement: hostFrame.appliedMovement,
      firstFrameSecs: FIRST_FRAME_SECS,
      clampDelta,
      markSessionDirty: (change) => markSessionDirty(change),
      paused: () => paused,
      h5a: h5aTickContext,
      multiplayerInboundStage,
      h5b: h5bTickContext,
      h5c: h5cTickContext,
      showLightning: (strike) => { authoritativeLightning = strike },
      runFrameStages: (deltaSecs) => {
        viewBobbing.frame(deltaSecs)
        const fishing = snapshotFishing().phase === 'bite'
        const observations: CrosshairFeedback[] = fishing ? [{ kind: 'fishing' }] : []
        if (sprintDenied) observations.push({ kind: 'hungerNoSprint' })
        const absorption = Effect.runSync(snapshotStatusEffects(gameplayState, gameplayCommit)).absorptionHealthPoints ?? 0
        if (absorption > 0) observations.push({ kind: 'absorption', points: Schema.decodeUnknownSync(ScreenIndexSchema)(Math.ceil(absorption)) })
        const miningProgress = inputState.miningProgress.get()
        const inventory = miningProgress !== null || bowFeedbackActive ? Effect.runSync(world.inventory.snapshot) : undefined
        const selectedItem = inventory?.slots[inventoryInteractionState.selectedHotbarIndex.get()]?.item
        const miningItem = selectedItem !== undefined && h5bMiningAndInventoryOperations.isLegacyGameplayItemType(selectedItem) ? selectedItem : null
        const mining = miningFeedbackOf(miningProgress, miningItem, playerSettingsWrites.applied.language)
        if (bowFeedbackActive && !paused && inventory !== undefined) {
          const arrows = inventory.slots.reduce((count, slot) => count + (slot?.item === 'arrow' ? slot.count : 0), 0)
          observations.push({
            kind: 'bow',
            drawSecs: Schema.decodeUnknownSync(ScreenNumberSchema)(bowUseState._tag === 'Drawing' ? bowUseState.chargeSecs : 0),
            arrows: Schema.decodeUnknownSync(ScreenIndexSchema)(arrows),
          })
        }
        const dismountKey = playerSettingsWrites.applied.bindings['sneak']
        if (hostVehicle.mountedVehicleId.get() !== undefined && dismountKey !== undefined) {
          observations.push({ kind: 'riding', key: keyDisplayName(KeyCode(dismountKey), playerSettingsWrites.applied.language) })
        }
        return hitFeedback.frame(deltaSecs).pipe(
          Effect.andThen(Effect.sync(() => crosshairFeedback.frame(deltaSecs, observations, mining))),
          Effect.andThen(runFrameStages(deltaSecs)),
        )
      },
      updateHeldToolInput: (frame) => Effect.gen(function* () {
        onboardingInput = {
          moving: frame !== undefined && (frame.held('moveForward') > 0 || frame.held('moveBackward') > 0 || frame.held('moveLeft') > 0 || frame.held('moveRight') > 0),
          mining: frame?.attackHeld ?? false,
        }
        const heldSlotIndex = hostHeldSlotIndex(inventoryInteractionState.selectedHotbarIndex.get())
        yield* Ref.set(gameplayState.selectedHotbarSlot, heldSlotIndex)
        const previousUse = heldUse
        heldUse = advanceHeldUse(previousUse, {
          dimension: yield* Effect.orDie(playerApi.dimension),
          held: heldSlotIndex !== undefined && (frame?.useHeld ?? false),
          triggered: frame?.useTriggered ?? false,
          spent: useSpent,
        })
        const down = heldUse.phase === 'down'
        if (down !== (previousUse.phase === 'down')) yield* setUseHeld(gameplayState, down)
        if (frame?.canPick === true && (yield* inputApi.wasActionJustTriggered('pickBlock', frame.walk))) {
          yield* hostPickBlock.request
        }
      }),
      drainChunkRenderFaults: () => drainChunkRenderFaults([...dimensionContexts.values()]),
      updateDebugOverlay: debugOverlay.update,
      failBoot,
      caveAmbienceRemainingSecs: hostFrame.caveAmbienceRemainingSecs,
      music: {
        music,
        playerApi,
        time,
        isUnderwater: () => hostSwimming.swimmingState.get().fullySubmerged,
        isCreativeMode,
        isMusicEnabled: () => playerSettingsWrites.applied.audioEnabled,
      },
      musicScene: hostFrame.musicScene,
    }).pipe(Effect.andThen(frameBoundary.outsideFrame(refreshHeldTool.pipe(Effect.andThen(refreshDeathMarker), Effect.andThen(refreshGoalPanel)))))
  })()

  Effect.runSync(multiplayerClientApi.applyServerMessages(worldHandshake.pending))
  signal.throwIfAborted()
  const browserPreview = await startHostPreview({
    container: gameShell,
    canvas,
    frameBoundary,
    inbound: multiplayerInboundStage,
    outbound: multiplayerOutboundStage,
    drainMultiplayerInbound,
    drainCraftingInbound,
    drainAnvilInbound,
    drainEnchantingInbound,
    drainPlayerDamageInbound,
    syncRenderedEntities,
    enqueueMultiplayerPlayerMove,
    failBoot,
    stopPreview: () => { void stopBrowserPreview?.() },
    bootOwnsGameplayScope: gameplayScopeOwner.owned,
    gameplayScope,
    releaseWorld: async () => {
      if (abortClosing !== undefined) await abortClosing
      await releaseVisit()
    },
    disposeQaSurface: qaTeardown.dispose,
    tick,
    requestBackgroundFlush: () => { if (!closingSession) requestBackgroundFlush() },
    disposeMultiplayer,
    disposeRuntime,
  })
  gameplayScopeOwner.relinquish()
  stopBrowserPreview = browserPreview.stop
  finishBrowserFrame = browserPreview.finishFrame
  startup.attachSession({
    save: requestFlush,
    discardJournal,
    stop: () => { void stopBrowserPreview?.() },
    lastSavedAtMillis: hostSaveIndicator.lastSavedAt,
    worldName: () => sessionMetadata.name,
    exportWorld,
    hold: pauseMenu.hold,
  })
  if (signal.aborted) {
    await browserPreview.stop()
    return undefined
  }
  return {
    quiesce: async () => {
      closingSession = true
      inventoryRuntime.stopPendingSaves()
      await saveCoordinator.quiesce()
      await worldVisit.quiesce()
      await settingsWrites.tail
    },
    close: async () => {
      stopContextLoss()
      await browserPreview.stop()
      startup.detachSession()
      hostLoading.dispose()
      gameShell.hidden = true
      requireElement('quit-root').hidden = true
      canvas.replaceWith(canvas.cloneNode(false))
    },
    quit: () => {
      if (startup.refuseUnsavedQuit()) return false
      pauseMenu.hold()
      inventoryRuntime.stopPendingSaves()
      hostQuit.start()
      return true
    },
  }
  } finally {
    if (gameplayScopeOwner.owned.get() && !signal.aborted) cleanupStarted()
    signal.removeEventListener('abort', closeOnAbort)
    disposeEarlyQa?.()
    if (gameplayScopeOwner.owned.get()) stopContextLoss()
    const closing = gameplayScopeOwner.closeIfOwned()
    if (abortClosing !== undefined) await abortClosing
    if (closing !== undefined) await closing
    if (gameplayScopeOwner.owned.get()) await releaseVisit()
  }
}

startHost(startup, bootGame, hostLoading, failBoot, (import.meta as ImportMeta & {
  readonly hot?: { readonly dispose: (handler: () => void) => void }
}).hot, (title) => {
  titleMenu = title
  disposeStartupQa ??= installStartupQa()
})
