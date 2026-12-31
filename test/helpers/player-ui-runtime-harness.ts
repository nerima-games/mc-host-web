import { makeEnchantCueAtPlayer } from '../../apps/web/audio-runtime'
import { createMutableState, mutableState } from '../../apps/web/mutable-state'
import { Effect, Result } from 'effect'
import { vi, type Mock } from 'vitest'
import { position, PositionAxis, VANILLA_CRAFTING_RECIPES } from '@nerima-games/mc-kernel'
import { emptyStatusEffectState } from '@nerima-games/mx-gameplay'
import {
  emptyPlayerStorage,
  itemStack,
  SPAWN_VITALS,
  type ContainerKind,
  type FurnaceState,
  type InventoryServiceApi,
  type ItemStack,
  type PlayerStorage,
} from '@nerima-games/mc-sim'
import type { ChestStorageSlotTarget } from '@nerima-games/mx-ui'
import { createContainerMachineStatus } from '../../apps/web/container-machine-status'
import type { InventoryInteractionInventory } from '../../apps/web/inventory-interaction'
import { initialPlayerSwimmingRuntimeState } from '../../apps/web/player-swimming-runtime'
import { TOUCH_LOOK_CONTROLLER_IDLE } from '../../apps/web/touch-input'
import {
  createPlayerUiRuntime,
  type InventoryMode,
  type PlayerUiRuntime,
  type PlayerUiRuntimeContext,
} from '../../apps/web/player-ui-runtime'

type HarnessContext = PlayerUiRuntimeContext
type HarnessRuntime = PlayerUiRuntime
type HarnessWorldWriteFailure = Effect.Error<ReturnType<HarnessContext['writeBlocks']>>
type HarnessInventoryClickFailure = Effect.Error<ReturnType<InventoryInteractionInventory['click']>>

type PlayerUiRuntimeHarnessState = {
  inventoryOpen: boolean
  inventoryMode: InventoryMode
  activeChestId: string | undefined
  activeChestContainer: { readonly kind: ContainerKind; readonly slots: ReadonlyArray<ItemStack | null> } | null
  selectedChest: ChestStorageSlotTarget | undefined
  chestFocus: ChestStorageSlotTarget
  chestStatus: string
  closeChestOnFacilityIdle: boolean
  furnaceFocus: 'input' | 'fuel' | 'output'
  furnaceStatus: string
  activeFurnaceKey: string | undefined
  furnaceState: FurnaceState | undefined
  selectedHotbarIndex: number
  multiplayer: boolean
  multiplayerInventorySelection: { source: number; remaining: number; mode: 'all' | 'split' } | null
  storage: PlayerStorage
  dirtyGeneration: number
  savedGeneration: number
  debounceTimer: number | undefined
  blocks: Map<string, number>
  worldWriteFailure: HarnessWorldWriteFailure | undefined
  equipmentActionStatus: string
  inventoryClickFailure: HarnessInventoryClickFailure | undefined
}

export type PlayerUiRuntimeHarness = {
  readonly state: PlayerUiRuntimeHarnessState
  readonly context: HarnessContext
  readonly runtime: HarnessRuntime
  readonly elements: {
    readonly body: FakeElement
    readonly document: {
      readonly body: FakeElement
      readonly pointerLockElement: object | null
      readonly exitPointerLock: Mock
    }
    readonly inventoryParent: FakeElement
    readonly touchControlsParent: FakeElement
    readonly swimmingHud: FakeElement
    readonly canvas: HTMLCanvasElement
    readonly requestedFrames: ReadonlyArray<FrameRequestCallback>
  }
  readonly views: {
    readonly inventoryView: PlayerUiRuntimeContext['inventoryView']
    readonly creativeView: PlayerUiRuntimeContext['creativeView']
    readonly craftingTableView: PlayerUiRuntimeContext['craftingTableView']
    readonly furnaceView: PlayerUiRuntimeContext['furnaceView']
    readonly mountScreen: Mock
    readonly chestView: PlayerUiRuntimeContext['chestView']
    readonly machineView: PlayerUiRuntimeContext['machineView']
    readonly anvilView: PlayerUiRuntimeContext['anvilView']
    readonly enchantingView: PlayerUiRuntimeContext['enchantingView']
    readonly renderHud: Mock
  }
  readonly calls: {
    readonly sendFacilityCommand: Mock
    readonly sendInventoryCommand: Mock
    readonly requestCrafting: Mock
    readonly writeBlocks: Mock<HarnessContext['writeBlocks']>
    readonly settleNetherPortals: Mock<HarnessContext['settleNetherPortals']>
  }
  readonly addPlayerStack: (slot: number, item: Parameters<typeof itemStack>[0], count: number) => void
  readonly makeSlot: (region: 'hotbar' | 'main' | 'crafting-grid' | 'armour' | 'offhand', index: number) => FakeElement
  readonly makeChestSlot: (region: 'chest' | 'player', slot: number) => FakeElement
  readonly makeFurnaceSlot: (slot: 'input' | 'fuel' | 'output') => FakeElement
  readonly makeCraftingOutput: () => FakeElement
}

export class FakeElement {
  hidden: boolean = false
  inert: boolean = false
  textContent: string = ''
  value: string = ''
  focused: boolean = false
  readonly attributes: Map<string, string> = new Map()
  readonly listeners: Map<string, Array<EventListenerOrEventListenerObject>> = new Map()
  readonly children: Array<FakeElement> = []
  parentElement: FakeElement | null = null
  readonly style: { setProperty: (name: string, value: string) => void } = { setProperty: () => {} }

  get dataset(): DOMStringMap {
    const values: Record<string, string> = {}
    for (const [attribute, value] of this.attributes) {
      if (!attribute.startsWith('data-')) continue
      const key = attribute.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
      values[key] = value
    }
    return values
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry !== listener))
  }

  append(child: FakeElement): void {
    child.parentElement = this
    this.children.push(child)
  }

  contains(target: FakeElement): boolean {
    for (let current: FakeElement | null = target; current !== null; current = current.parentElement) {
      if (current === this) return true
    }
    return false
  }

  matches(selector: string): boolean {
    const attributes = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]
    return attributes.length > 0 && attributes.every(([, name, expected]) => {
      const value = this.attributes.get(name ?? '')
      return expected === undefined ? value !== undefined : value === expected
    })
  }

  closest<T extends FakeElement = FakeElement>(selector: string): T | null {
    for (let current: FakeElement | null = this; current !== null; current = current.parentElement) {
      if (current.matches(selector)) return current as T
    }
    return null
  }

  querySelectorAll<T extends Element = Element>(selector: string): NodeListOf<T> {
    const matches: Array<FakeElement> = []
    const visit = (element: FakeElement): void => {
      for (const child of element.children) {
        if (child.matches(selector)) matches.push(child)
        visit(child)
      }
    }
    visit(this)
    return matches as unknown as NodeListOf<T>
  }

  querySelector<T extends Element = Element>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null
  }

  focus(): void {
    this.focused = true
  }

  dispatch(type: string, target: FakeElement, init: Readonly<Record<string, unknown>> = {}): Event {
    const event = new Event(type, { cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value })
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === 'function') listener(event)
      else listener.handleEvent(event)
    }
    return event
  }
}

/**
 * Builds the runtime over fakes. `overrides` replaces context members; by
 * default deferred work runs at once, since most tests drive the listeners'
 * logic rather than the frame-boundary routing.
 */
export const createPlayerUiRuntimeHarness = (
  overrides: Partial<HarnessContext> = {},
): PlayerUiRuntimeHarness => {
  const state = {
    inventoryOpen: false,
    inventoryMode: 'player' as InventoryMode,
    activeChestId: 'chest-42' as string | undefined,
    activeChestContainer: null as { readonly kind: ContainerKind; readonly slots: ReadonlyArray<ItemStack | null> } | null,
    selectedChest: undefined as ChestStorageSlotTarget | undefined,
    chestFocus: { region: 'chest', slot: 0 } as ChestStorageSlotTarget,
    chestStatus: '',
    closeChestOnFacilityIdle: false,
    furnaceFocus: 'input' as 'input' | 'fuel' | 'output',
    furnaceStatus: '',
    activeFurnaceKey: undefined as string | undefined,
    furnaceState: undefined as FurnaceState | undefined,
    selectedHotbarIndex: 0,
    multiplayer: true,
    multiplayerInventorySelection: null as { source: number; remaining: number; mode: 'all' | 'split' } | null,
    storage: emptyPlayerStorage(),
    dirtyGeneration: 0,
    savedGeneration: 0,
    debounceTimer: undefined as number | undefined,
    blocks: new Map<string, number>(),
    worldWriteFailure: undefined as HarnessWorldWriteFailure | undefined,
    equipmentActionStatus: '',
    inventoryClickFailure: undefined as HarnessInventoryClickFailure | undefined,
  }
  const body = new FakeElement()
  let pointerLockElement: object | null = null
  const document = {
    body,
    get pointerLockElement() { return pointerLockElement },
    exitPointerLock: vi.fn(() => { pointerLockElement = null }),
  }
  const inventoryParent = new FakeElement()
  const touchControlsParent = new FakeElement()
  const swimmingHud = new FakeElement()
  const canvas = {} as HTMLCanvasElement
  const requestedFrames: Array<FrameRequestCallback> = []
  const window = {
    requestAnimationFrame: (callback: FrameRequestCallback): number => {
      requestedFrames.push(callback)
      return requestedFrames.length
    },
  }
  const makeView = () => ({
    root: { style: { setProperty: vi.fn() } },
    render: vi.fn(),
  })
  const inventoryView = makeView() as unknown as HarnessContext['inventoryView']
  const creativeView = { render: vi.fn() }
  const craftingTableView = makeView() as unknown as HarnessContext['craftingTableView']
  const furnaceView = makeView() as unknown as HarnessContext['furnaceView']
  const mountScreen = vi.fn()
  const chestView = makeView() as unknown as HarnessContext['chestView']
  const machineView = makeView() as unknown as HarnessContext['machineView']
  const containerMachineStatus = createContainerMachineStatus()
  const anvilView = makeView() as unknown as HarnessContext['anvilView']
  const enchantingView = makeView() as unknown as HarnessContext['enchantingView']
  const renderHud = vi.fn()
  const sendFacilityCommand = vi.fn(() => true)
  const sendInventoryCommand = vi.fn(() => true)
  const requestCrafting = vi.fn()
  const writeBlocks = vi.fn<HarnessContext['writeBlocks']>(() =>
    state.worldWriteFailure === undefined ? Effect.void : Effect.fail(state.worldWriteFailure))
  const settleNetherPortals = vi.fn<HarnessContext['settleNetherPortals']>(() => Effect.void)
  const audio: HarnessContext['audio'] = { play: vi.fn() }
  const playerPose = {
    feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    yawRadians: 0,
    pitchRadians: 0,
  }
  const inventoryService: InventoryInteractionInventory = {
    click: () => state.inventoryClickFailure === undefined
      ? Effect.succeed({ _tag: 'NoChange', carried: undefined })
      : Effect.fail(state.inventoryClickFailure),
    snapshot: Effect.sync(() => ({
      slots: state.storage.inventory.slots.map((stack) => stack ?? undefined),
    })),
    previewCraft: () => Effect.succeed({ _tag: 'NoMatch' }),
  }
  const context: HarnessContext = {
    deferToFrameBoundary: (work) => work(),
    document: document as unknown as Document,
    window,
    canvas,
    inventoryParent: inventoryParent as unknown as HTMLElement,
    touchControlsParent: touchControlsParent as unknown as HTMLElement,
    swimmingHud: swimmingHud as unknown as HTMLElement,
    documentBody: body as unknown as HTMLElement,
    touchAvailable: false,
    getLanguage: () => 'ja',
    isOverlayOpen: () => false,
    inventoryPresentations: {
      player: { label: 'Player inventory', width: 2, height: 2 },
      creative: { label: 'Creative inventory', width: 0, height: 0 },
      craftingTable: { label: 'Crafting', width: 3, height: 3 },
      furnace: { label: 'Furnace', width: 3, height: 1 },
      chest: { label: 'Chest', width: 9, height: 3 },
      anvil: { label: 'Anvil', width: 3, height: 1 },
      enchanting: { label: 'Enchanting', width: 3, height: 1 },
    },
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
    inventoryService,
    recipeTable: VANILLA_CRAFTING_RECIPES,
    worldInventory: {} as InventoryServiceApi,
    get inventoryStorageSnapshot() { return Effect.sync(() => state.storage) },
    updatePlayerStorage: (change) => {
      state.storage = change(state.storage)
      return Result.succeed(undefined)
    },
    getPlayerDimension: () => Effect.succeed('overworld'),
    restorePlayerForDimension: () => Effect.succeed(undefined),
    respawnFeetPosition: () => Result.succeed(position(PositionAxis(0), PositionAxis(64), PositionAxis(0))),
    notify: () => {},
    getOrCreateDimensionChunkContext: (() => ({})) as unknown as HarnessContext['getOrCreateDimensionChunkContext'],
    getPlayerPose: () => Effect.succeed(playerPose),
    readBlockWithStateAt: () => Effect.die('the UI harness has no block states'),
    readBlockAt: (cell) => Effect.sync(() => {
      const block = state.blocks.get(`${String(cell.x)},${String(cell.y)},${String(cell.z)}`)
      return block === undefined ? { _tag: 'Unavailable' } : { _tag: 'Block', block }
    }),
    getEntitiesForExplosion: () => [],
    setBlockEffect: () => Effect.succeed(undefined),
    writeBlocks,
    settleNetherPortals,
    resolveExplosionEffects: vi.fn(),
    getActiveSeed: () => 0,
    endPortalFrames: new Map(),
    endPortalFrameKey: (position) => `${String(position.x)},${String(position.y)},${String(position.z)}`,
    getEndPortalComplete: () => false,
    setEndPortalComplete: vi.fn(),
    getExitPortalMaterialized: () => false,
    drainEndPortalTravels: () => Effect.succeed([]),
    getEyeOfEnderRuntimeState: () => ({ nextId: 0, eyes: [] }),
    setEyeOfEnderRuntimeState: vi.fn(),
    getNextEyeOfEnderBreaks: () => undefined,
    setNextEyeOfEnderBreaks: vi.fn(),
    sendEndProgressCommand: vi.fn(() => true),
    alignActiveDimension: vi.fn(),
    queueEndAudio: vi.fn(),
    customNames: new Map(),
    audio,
    playEnchantCueAtPlayer: makeEnchantCueAtPlayer(audio, () => playerPose.feetPosition),
    getMultiplayer: () => state.multiplayer,
    getPlayerHealthPoints: () => 20,
    getSyncedPlayerHealthPoints: () => 20,
    getVitalsDamageSnapshot: () => SPAWN_VITALS,
    applyVitalsDamage: vi.fn(),
    restoreVitalsDamage: vi.fn(),
    getStatusEffects: () => emptyStatusEffectState(),
    setStatusEffects: vi.fn(),
    isCreativeMode: false,
    queuePlayerDamage: vi.fn(),
    handleLocalPlayerDeath: vi.fn(),
    setSwimmingState: vi.fn(),
    resetSimState: vi.fn(),
    getBowInteractionLocked: () => false,
    getPaused: () => false,
    touchLookState: createMutableState(TOUCH_LOOK_CONTROLLER_IDLE),
    clearHeldInput: vi.fn(),
    getSwimmingState: initialPlayerSwimmingRuntimeState,
    getFishingSession: () => undefined,
    setFishingResultState: vi.fn(),
    inventoryOpen: mutableState(() => state.inventoryOpen, (open) => { state.inventoryOpen = open }),
    getInventoryMode: () => state.inventoryMode,
    setInventoryMode: (mode) => { state.inventoryMode = mode },
    getActiveChestId: () => state.activeChestId,
    setActiveChestId: (id) => { state.activeChestId = id },
    setChestSelected: (target) => { state.selectedChest = target },
    setChestFocus: (target) => { state.chestFocus = target },
    setChestStatus: (status) => { state.chestStatus = status },
    setCloseChestOnFacilityIdle: (close) => { state.closeChestOnFacilityIdle = close },
    setInventoryFocus: vi.fn(),
    setFurnaceFocus: (slot) => { state.furnaceFocus = slot },
    setFurnaceStatus: (status) => { state.furnaceStatus = status },
    getEquipmentActionStatus: () => state.equipmentActionStatus,
    setEquipmentActionStatus: (status) => { state.equipmentActionStatus = status },
    getInventoryDragSource: () => undefined,
    setInventoryDragSource: vi.fn(),
    getMultiplayerInventorySelection: () => state.multiplayerInventorySelection,
    setMultiplayerInventorySelection: (selection) => { state.multiplayerInventorySelection = selection },
    hasPendingCrafting: () => false,
    sendInventoryCommand,
    requestCrafting,
    requestAnvil: vi.fn(() => true),
    requestEnchanting: vi.fn(() => true),
    moveItemMetadata: vi.fn(),
    equipmentMetadataKey: (slot) => `equipment:${slot}`,
    setEnchantmentSeed: vi.fn(),
    getVitalsSnapshot: () => ({ totalExperience: 0 }),
    getInventorySnapshot: () => Effect.sync(() => state.storage.inventory),
    restoreVitalsAtExperience: vi.fn(() => Result.succeed(undefined)),
    setAnvilName: vi.fn(),
    setAnvilStatus: vi.fn(),
    setEnchantingStatus: vi.fn(),
    getSelectedHotbarIndex: () => state.selectedHotbarIndex,
    renderHud,
    getTotalExperience: () => 0,
    getExperienceLevel: () => 0,
    getEnchantmentSeed: () => 0,
    getEnchantingTable: () => ({ at: { x: 0, y: 64, z: 0 }, bookshelfCount: 15 }),
    getAnvilName: () => '',
    getAnvilStatus: () => '',
    getEnchantingStatus: () => '',
    getChestSelected: () => state.selectedChest,
    getChestFocus: () => state.chestFocus,
    getChestStatus: () => state.chestStatus,
    getFurnaceFocus: () => state.furnaceFocus,
    getFurnaceStatus: () => state.furnaceStatus,
    getInventoryFocus: () => ({ kind: 'slot', region: 'hotbar', index: 0 }),
    getActiveChestContainer: () => state.activeChestContainer,
    transferContainerItem: () => ({ _tag: 'ContainerNotFound' }),
    containerMetadataKey: (containerId, slot) => `${containerId}:${String(slot)}`,
    sameItemMetadata: () => true,
    copyItemMetadata: vi.fn(),
    deleteItemMetadata: vi.fn(),
    getActiveFurnaceState: () => state.furnaceState,
    getActiveFurnaceKey: () => state.activeFurnaceKey,
    removeInventoryAt: () => Effect.succeed({ _tag: 'Unavailable' }),
    addInventoryItem: () => Effect.succeed(0),
    updateActiveFurnaceState: (furnace) => {
      if (state.activeFurnaceKey === undefined) return false
      state.furnaceState = furnace
      return true
    },
    sendFacilityCommand,
    closeTrade: vi.fn(),
    tradeOpen: createMutableState(false),
    closeBrewing: vi.fn(),
    brewingOpen: createMutableState(false),
    resetPrimaryAttackGesture: vi.fn(),
    clearMultiplayerInventorySelection: () => { state.multiplayerInventorySelection = null },
    markSessionDirty: vi.fn(),
    getDirtyGeneration: () => state.dirtyGeneration,
    setDirtyGeneration: (generation) => { state.dirtyGeneration = generation },
    getSavedGeneration: () => state.savedGeneration,
    getDebounceTimer: () => state.debounceTimer,
    setDebounceTimer: (timer) => { state.debounceTimer = timer },
    scheduleDebounce: vi.fn(() => 1),
    clearDebounce: vi.fn(),
    saveSession: async () => {},
    automaticSave: (flush) => flush(),
    saveDebounceMs: 1,
    renderCrosshair: vi.fn(),
    ...overrides,
  }

  vi.stubGlobal('Element', FakeElement)
  const runtime = createPlayerUiRuntime(context)
  const addPlayerStack = (slot: number, item: Parameters<typeof itemStack>[0], count: number): void => {
    const inventory = [...state.storage.inventory.slots]
    // Harness callers pass valid stacks; an invalid one is a broken test fixture.
    inventory[slot] = Result.getOrThrow(itemStack(item, count))
    state.storage = { ...state.storage, inventory: { ...state.storage.inventory, slots: inventory } }
  }
  const makeSlot = (region: 'hotbar' | 'main' | 'crafting-grid' | 'armour' | 'offhand', index: number): FakeElement => {
    const group = new FakeElement()
    group.setAttribute('data-region', region)
    inventoryParent.append(group)
    const slot = new FakeElement()
    slot.setAttribute('role', 'button')
    slot.setAttribute('data-mx-ui', 'slot')
    slot.setAttribute('data-slot-index', String(index))
    group.append(slot)
    return slot
  }
  const makeChestSlot = (region: 'chest' | 'player', slot: number): FakeElement => {
    const target = new FakeElement()
    target.setAttribute('data-interaction-target', 'chest-storage-slot')
    target.setAttribute('data-interaction-region', region)
    target.setAttribute('data-interaction-slot', String(slot))
    inventoryParent.append(target)
    return target
  }
  const makeFurnaceSlot = (slot: 'input' | 'fuel' | 'output'): FakeElement => {
    const target = new FakeElement()
    target.setAttribute('data-interaction-target', 'furnace-slot')
    target.setAttribute('data-interaction-slot', slot)
    inventoryParent.append(target)
    return target
  }
  const makeCraftingOutput = (): FakeElement => {
    const target = new FakeElement()
    target.setAttribute('role', 'button')
    target.setAttribute('data-mx-ui', 'crafting-output')
    inventoryParent.append(target)
    return target
  }

  return {
    state,
    context,
    runtime,
    elements: { body, document, inventoryParent, touchControlsParent, swimmingHud, canvas, requestedFrames },
    views: { inventoryView, creativeView, craftingTableView, furnaceView, mountScreen, chestView, machineView, anvilView, enchantingView, renderHud },
    calls: { sendFacilityCommand, sendInventoryCommand, requestCrafting, writeBlocks, settleNetherPortals },
    addPlayerStack,
    makeSlot,
    makeChestSlot,
    makeFurnaceSlot,
    makeCraftingOutput,
  }
}

export const makeChestCloseButton = (): FakeElement => {
  const closeButton = new FakeElement()
  closeButton.setAttribute('data-interaction-target', 'chest-storage-close')
  return closeButton
}
