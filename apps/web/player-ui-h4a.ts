import { type MutableState } from './mutable-state'
import type { SessionModal } from './entrypoints/host-session-overlays'
import type { HostQuit } from './entrypoints/host-quit'
import { Result } from 'effect'
import { type BlockRegistryResolutionFailure, type MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { addExperience as addVitalsExperience, EQUIPMENT_SLOTS, ExperienceDelta } from '@nerima-games/mc-sim'
import {
  crosshairViewModel,
  createPauseMenuView,
  hudViewModel,
  pauseMenuViewModel,
  type DomElement,
  type DomInputElement,
  type DomInteractiveElement,
} from '@nerima-games/mx-ui'
import {
  miningProgressFraction,
  spawnDroppedItems as spawnDroppedItemsForWorld,
  type EnchantedItem,
  type MiningProgressState,
} from '@nerima-games/mx-gameplay'
import type { DeathSite } from './death-marker'
import type { DeathSummary } from './death-summary'
import { deathDropsFromPlayerStorage, recordDroppedItemMetadata } from './player-death'
import { type DroppedItemMetadata } from './dropped-item-metadata'
import { type PlayerSettingsV1 } from './settings'
import type { PointerStateController } from './pointer-state'
import { type SessionState } from './session-persistence'
import { sessionSaveFailureMessage } from './session-save-coordinator'
import { type BedRespawnLocation } from './sleep-runtime'

// docs/ux/90-strings.md `pause.relockFailed`.
const RELOCK_FAILED_MESSAGE: Readonly<Record<PlayerSettingsV1['language'], string>> = {
  ja: 'カーソルを固定できませんでした。ブラウザの制限で、Esc の直後は約1秒待つ必要があります。もう一度クリックしてください。',
  en: 'Couldn\'t lock the cursor. Browsers require about a second after Esc. Please click again.',
}

type CrosshairView = {
  readonly render: (viewModel: Result.Result.Success<ReturnType<typeof crosshairViewModel>>) => void
}

export type H4aCrosshairContext = {
  readonly crosshair: CrosshairView
  readonly getPaused: () => boolean
  readonly inventoryOpen: MutableState<boolean>
  readonly tradeOpen: MutableState<boolean>
  readonly brewingOpen: MutableState<boolean>
  readonly getMiningProgress: () => MiningProgressState | null
  readonly getLastHitAtSecs: () => number | undefined
}

export const renderCrosshair = (
  context: H4aCrosshairContext,
  nowSecs: MonotonicTimeSecs,
): void => {
  const modals: Parameters<typeof crosshairViewModel>[0]['modals'] =
    context.getPaused() ? ['pause'] : context.inventoryOpen.get() || context.tradeOpen.get() || context.brewingOpen.get() ? ['inventory'] : []
  const miningProgress = context.getMiningProgress()
  // Every input crosshairViewModel can reject is constant or already validated: modals
  // are ScreenId literals, lastHitAtSecs is a MonotonicTimeSecs recorded by the frame (finite,
  // non-negative), pulseSecs is the library default, breakProgress is a MiningProgressFraction
  // decoded as finite in [0, 1], and nowSecs is a MonotonicTimeSecs (finite, non-negative).
  context.crosshair.render(Result.getOrThrow(crosshairViewModel({
    modals,
    lastHitAtSecs: context.getLastHitAtSecs(),
    breakProgress: miningProgress === null ? undefined : miningProgressFraction(miningProgress),
  }, nowSecs)))
}


export const createCrosshairRenderer = (
  context: H4aCrosshairContext,
  readNowSecs: () => MonotonicTimeSecs,
): ((nowSecs?: MonotonicTimeSecs) => void) => (nowSecs = readNowSecs()) => {
  renderCrosshair(context, nowSecs)
}
type StatusEffectView = {
  readonly type: string
  readonly remainingSecs: number
}

export type H4aHudContext = {
  readonly render: (viewModel: ReturnType<typeof hudViewModel>) => void
  readonly getHudInput: () => Parameters<typeof hudViewModel>
  readonly getActiveEffects: () => ReadonlyArray<StatusEffectView>
  readonly statusEffectsHud: Pick<HTMLElement, 'hidden' | 'textContent'>
  readonly documentBody: Pick<HTMLElement, 'setAttribute'>
}

export const renderPlayerHud = (context: H4aHudContext): void => {
  context.render(hudViewModel(...context.getHudInput()))
  const activeEffects = context.getActiveEffects()
  context.statusEffectsHud.hidden = activeEffects.length === 0
  context.statusEffectsHud.textContent = activeEffects
    .map((effect) => `${effect.type}: ${Math.ceil(effect.remainingSecs)}s`)
    .join(' | ')
  context.documentBody.setAttribute('data-status-effects', activeEffects
    .map((effect) => `${effect.type}:${Math.ceil(effect.remainingSecs)}`)
    .join(','))
}

type SpawnDrop = Parameters<typeof spawnDroppedItemsForWorld>[1][number]
type EquipmentSlot = typeof EQUIPMENT_SLOTS[number]
type Vitals = Parameters<typeof addVitalsExperience>[0]
type Dimension = SessionState['dimension']

export type H4aDeathContext = {
  readonly getPlayerPosition: () => Parameters<typeof deathDropsFromPlayerStorage>[1]
  readonly getStorageSnapshot: () => Parameters<typeof deathDropsFromPlayerStorage>[0]
  readonly customNames: Map<string, string>
  readonly enchantedItems: Map<string, EnchantedItem>
  readonly getFramesTotal: () => number
  readonly spawnDroppedItems: (drops: ReadonlyArray<SpawnDrop>) => ReadonlyArray<{ readonly id: string }>
  readonly getPlayerDimension: () => Dimension
  readonly droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  readonly droppedItemMetadata: Map<string, DroppedItemMetadata>
  readonly equipmentMetadataKey: (slot: EquipmentSlot) => string
  readonly restoreEmptyStorage: () => void
  readonly getVitalsSnapshot: () => Vitals
  readonly restoreVitals: (vitals: Vitals) => void
  readonly setDeathDropDimension: (dimension: Dimension) => void
  readonly markSessionDirty: () => void
  readonly recordDeathSite: (site: DeathSite) => void
  readonly getExperienceLevel: () => number
  readonly recordDeathSummary: (summary: Omit<DeathSummary, 'diedAtSecs'>) => void
}

export const handleLocalPlayerDeath = (context: H4aDeathContext): void => {
  const deathPosition = context.getPlayerPosition()
  const storage = context.getStorageSnapshot()
  const drops = deathDropsFromPlayerStorage(storage, deathPosition, {
    customNames: Object.fromEntries(context.customNames),
    enchantedItems: Object.fromEntries(context.enchantedItems),
  })
  const summary = {
    items: drops.reduce((total, drop) => total + drop.count, 0),
    kinds: new Set(drops.map((drop) => drop.item)).size,
    lostLevels: context.getExperienceLevel(),
  }
  if (drops.length > 0) {
    const dropped = context.spawnDroppedItems(drops.map(({ customName: _customName, enchantments: _enchantments, ...drop }) => ({
      ...drop,
      eligibleFromFrame: context.getFramesTotal() + 1,
    })))
    const dimension = context.getPlayerDimension()
    context.recordDeathSite({
      dimension,
      position: deathPosition,
      dropIds: new Set(dropped.map((entity) => String(entity.id))),
    })
    dropped.forEach((entity, index) => {
      const drop = drops[index]
      if (drop === undefined) return
      recordDroppedItemMetadata(context.droppedItemMetadata, context.droppedItemMetadataKey(dimension, String(entity.id)), drop)
    })
  }
  context.recordDeathSummary(summary)
  storage.inventory.slots.forEach((_stack, index) => {
    context.customNames.delete(String(index))
    context.enchantedItems.delete(String(index))
  })
  for (const slot of EQUIPMENT_SLOTS) {
    context.customNames.delete(context.equipmentMetadataKey(slot))
    context.enchantedItems.delete(context.equipmentMetadataKey(slot))
  }
  context.restoreEmptyStorage()
  const vitals = context.getVitalsSnapshot()
  // TotalExperience is branded finite, so its negation always satisfies ExperienceDelta.
  context.restoreVitals(addVitalsExperience(vitals, ExperienceDelta(-vitals.totalExperience)))
  context.setDeathDropDimension(context.getPlayerDimension())
  context.markSessionDirty()
}

export type H4aRespawnContext = {
  readonly resetPrimaryAttackGesture: () => void
  readonly resetBowUse: () => void
  readonly resetProjectileStates: () => void
  readonly unmountVehicle: () => void
  readonly cancelFishing: () => void
  readonly resetSwimming: () => void
  readonly respawnVitals: () => void
  readonly clearGameplayDeathState: () => void
  readonly validRespawnLocation: () => Result.Result<BedRespawnLocation | null, BlockRegistryResolutionFailure>
  readonly clearRespawnLocation: () => void
  readonly leaveSleep: () => void
  readonly restorePlayerForRespawn: (location: BedRespawnLocation | null) => void
  readonly clearDeathDropDimension: () => void
  readonly resetSimState: (physicsEnabled: boolean) => void
  readonly setInventoryOpen: (open: boolean) => void
  readonly syncTouchControls: () => void
  readonly renderPlayerUi: () => void
  readonly markSessionDirty: () => void
}

// The bed check only reads the world, so it runs before any reset: a failed
// read returns with the dead player's state untouched.
export const respawnPlayer = (context: H4aRespawnContext): Result.Result<void, BlockRegistryResolutionFailure> => {
  const checkedRespawn = context.validRespawnLocation()
  if (Result.isFailure(checkedRespawn)) return Result.fail(checkedRespawn.failure)
  const validRespawn = checkedRespawn.success
  context.resetPrimaryAttackGesture()
  context.resetBowUse()
  context.resetProjectileStates()
  context.unmountVehicle()
  context.cancelFishing()
  context.resetSwimming()
  context.respawnVitals()
  context.clearGameplayDeathState()
  if (validRespawn === null) context.clearRespawnLocation()
  context.leaveSleep()
  context.restorePlayerForRespawn(validRespawn)
  context.clearDeathDropDimension()
  context.resetSimState(true)
  context.setInventoryOpen(false)
  context.syncTouchControls()
  context.renderPlayerUi()
  context.markSessionDirty()
  return Result.void
}

const SAVE_AND_QUIT_SETTINGS_FAILURE_MESSAGE = 'Save failed. Your world is still open; please try again.'

export type PointerLockPauseFailure = {
  readonly _tag: 'PointerLockPauseFailure'
  readonly cause: unknown
}

export type PauseSaveQuitFailure = {
  readonly _tag: 'PauseSaveQuitFailure'
  // One rejection reason per failed write, the world save first.
  readonly cause: ReadonlyArray<unknown>
}

const RESTORING_DISPLAY_MESSAGE: Readonly<Record<PlayerSettingsV1['language'], string>> = {
  ja: '画面を復元しています',
  en: 'Restoring the display',
}

type PauseButton = DomInteractiveElement & Pick<HTMLElement, 'getAttribute' | 'hasAttribute'>

export type PlayerPauseContext<Button extends PauseButton> = {
  /** Runs `work` at the next frame boundary; resume, pointer-lock pause, and gameplay-modal close use it. */
  readonly deferToFrameBoundary: (work: () => void) => void
  readonly getPlayerSettings: () => PlayerSettingsV1
  readonly pointer: Pick<PointerStateController, 'get' | 'send' | 'subscribe'>
  readonly getPaused: () => boolean
  readonly setPaused: (paused: boolean) => void
  readonly overlay: SessionModal
  readonly brewingOpen: MutableState<boolean>
  readonly closeBrewing: () => void
  readonly tradeOpen: MutableState<boolean>
  readonly closeTrade: () => void
  readonly inventoryOpen: MutableState<boolean>
  readonly closeInventory: () => void
  readonly resetPrimaryAttackGesture: () => void
  readonly resetBowUse: () => void
  readonly renderCrosshair: () => void
  readonly syncTouchControls: () => void
  /** True when the host keeps the player here because quitting would discard the world. */
  readonly refuseUnsavedQuit: () => boolean
  readonly requestFlush: () => Promise<void>
  readonly drainSettingsWrites: () => Promise<void>
  readonly quit: Pick<HostQuit, 'start' | 'sessionSaved' | 'abort'>
  readonly document: {
    createElement(tag: 'button'): Button
    createElement(tag: 'input'): DomInputElement
    createElement(tag: string): DomElement
    readonly body: Pick<HTMLElement, 'setAttribute'>
    readonly activeElement: unknown
    readonly pointerLockElement: unknown
    addEventListener(type: string, listener: EventListener): void
    removeEventListener(type: string, listener: EventListener): void
    exitPointerLock(): void
  }
  readonly window: { readonly location: Pick<Location, 'assign'> }
  readonly parent: DomElement & Pick<HTMLElement, 'inert' | 'hidden'>
  readonly canvas: DomElement & { focus(): void; requestPointerLock(): void | Promise<void> }
  readonly gameShell: Pick<HTMLElement, 'inert'>
  readonly settingsView: {
    readonly isOpen: () => boolean
    readonly open: (settings: PlayerSettingsV1, returnFocusTo: Button) => void
    readonly close: () => void
  }
  readonly canPause: () => boolean
  readonly clearGameplayInput: () => void
  readonly onFailure: (failure: PointerLockPauseFailure | PauseSaveQuitFailure) => void
}

export const installPlayerPauseMenu = <Button extends PauseButton>(context: PlayerPauseContext<Button>): {
  readonly handleEscape: () => void
  readonly closeSettings: () => void
  readonly reportError: (message: string) => void
  readonly clearError: () => void
  /**
   * Pauses the session and takes no input for the pause menu until every hold
   * is released, for while a screen covers the game. Releasing leaves the
   * session paused.
   */
  readonly hold: (notice?: 'restoring-display') => () => void
  readonly destroy: () => void
} => {
  let disposed = false
  let pointerLockUsed = context.document.pointerLockElement === context.canvas
  // A lock taken while the page was still loading predates this listener.
  if (pointerLockUsed) context.pointer.send({ _tag: 'LockChanged', locked: true })
  let resumePending = false
  let settingsOpen = false
  let holds = 0
  const createdButtons: Array<Button> = []
  function createElement(tag: 'button'): Button
  function createElement(tag: 'input'): DomInputElement
  function createElement(tag: string): DomElement
  function createElement(tag: string): DomElement {
    if (tag === 'button') {
      const button = context.document.createElement('button')
      createdButtons.push(button)
      return button
    }
    return context.document.createElement(tag)
  }
  const render = (): void => {
    context.parent.hidden = !context.getPaused()
    view.render(pauseMenuViewModel(context.getPaused() ? settingsOpen ? ['pause', 'settings'] : ['pause'] : []))
  }
  const hasGameplayModal = (): boolean => context.overlay.isOpen()
    || context.brewingOpen.get() || context.tradeOpen.get() || context.inventoryOpen.get()
  const closeGameplayModal = (): void => {
    if (context.overlay.isOpen()) context.overlay.dismiss()
    else if (context.brewingOpen.get()) context.closeBrewing()
    else if (context.tradeOpen.get()) context.closeTrade()
    else if (context.inventoryOpen.get()) context.closeInventory()
  }
  const applyPaused = (next: boolean): void => {
    context.clearGameplayInput()
    context.resetPrimaryAttackGesture()
    if (next) context.resetBowUse()
    context.setPaused(next)
    context.gameShell.inert = next
    context.parent.hidden = !next
    context.document.body.setAttribute('data-session-paused', String(next))
    context.renderCrosshair()
    context.syncTouchControls()
    if (!next) {
      clearError()
      context.canvas.focus()
    }
  }
  const pause = (fromLockLoss: boolean): void => {
    if (disposed) return
    if (context.getPaused() || !context.canPause() || context.settingsView.isOpen() || hasGameplayModal()) {
      if (!fromLockLoss && !context.getPaused()) closeGameplayModal()
      render()
      return
    }
    resumePending = false
    settingsOpen = false
    applyPaused(true)
    if (fromLockLoss) {
      // The view owns the entry transition and Resume focus for both entry paths.
      view.render(pauseMenuViewModel([]))
      view.handleEscape()
    } else {
      render()
    }
    if (context.document.pointerLockElement === context.canvas) {
      context.pointer.send({ _tag: 'ReleaseForUi' })
      context.document.exitPointerLock()
    }
  }
  const finishResume = (): void => {
    if (disposed || !resumePending || !context.getPaused() || settingsOpen || context.settingsView.isOpen()) return
    if (pointerLockUsed && context.document.pointerLockElement !== context.canvas) return
    resumePending = false
    settingsOpen = false
    applyPaused(false)
    render()
  }
  const failResume = (cause: unknown): void => {
    if (disposed || !resumePending) return
    resumePending = false
    render()
    context.pointer.send({ _tag: 'LockError' })
    context.onFailure({ _tag: 'PointerLockPauseFailure', cause })
  }
  const resume = (): void => {
    render()
    if (holds > 0 || resumePending || !context.getPaused()) return
    resumePending = true
    if (!pointerLockUsed || context.document.pointerLockElement === context.canvas) {
      context.deferToFrameBoundary(finishResume)
      return
    }
    // The native request must stay in the button's user gesture, before the frame boundary.
    context.pointer.send({ _tag: 'RequestLock' })
    const requested = Result.try(() => context.canvas.requestPointerLock())
    if (Result.isFailure(requested)) failResume(requested.failure)
    else if (requested.success !== undefined) void requested.success.catch(failResume)
  }
  const hold = (notice?: 'restoring-display'): (() => void) => {
    if (disposed) return () => {}
    holds += 1
    resumePending = false
    if (context.settingsView.isOpen()) context.settingsView.close()
    // Not `pause`: it would close an open gameplay screen instead of pausing,
    // and it refuses a dead player, while a covered game has to stop either way.
    if (!context.getPaused()) applyPaused(true)
    render()
    context.parent.inert = true
    if (context.document.pointerLockElement === context.canvas) {
      context.pointer.send({ _tag: 'ReleaseForUi' })
      context.document.exitPointerLock()
    }
    const message = notice === undefined ? undefined : RESTORING_DISPLAY_MESSAGE[context.getPlayerSettings().language]
    if (message !== undefined) reportError(message)
    let released = false
    return () => {
      if (released) return
      released = true
      holds -= 1
      if (message !== undefined) clearError()
      context.parent.inert = holds > 0
    }
  }
  const saveAndQuit = (): void => {
    if (disposed || !context.getPaused() || settingsOpen || saveQuitButton.getAttribute('aria-busy') === 'true') return
    if (context.refuseUnsavedQuit()) return
    saveQuitButton.setAttribute('aria-busy', 'true')
    saveQuitButton.setAttribute('disabled', '')
    clearError()
    // The quit screen covers the menu, and the save must not race the game.
    const release = hold()
    context.quit.start()
    // allSettled keeps one result per write: the message names each failed write,
    // and the button stays busy until both have settled.
    void Promise.allSettled([context.requestFlush().then(context.quit.sessionSaved), context.drainSettingsWrites()])
      .then(([session, settings]) => {
        if (disposed) return
        if (session.status === 'fulfilled' && settings.status === 'fulfilled') {
          context.window.location.assign('./')
          return
        }
        context.quit.abort()
        release()
        reportError([
          ...(session.status === 'rejected' ? [sessionSaveFailureMessage(session.reason)] : []),
          ...(settings.status === 'rejected' ? [SAVE_AND_QUIT_SETTINGS_FAILURE_MESSAGE] : []),
        ].join(' '))
        context.onFailure({
          _tag: 'PauseSaveQuitFailure',
          cause: [session, settings].flatMap((result) => result.status === 'rejected' ? [result.reason] : []),
        })
      })
      .finally(() => {
        saveQuitButton.removeAttribute('aria-busy')
        saveQuitButton.removeAttribute('disabled')
      })
  }
  const view = createPauseMenuView({ createElement }, context.parent, {
    onModalStackChange: (stack) => {
      if (stack.length === 0) {
        resume()
      } else if (stack.includes('settings')) {
        resumePending = false
        settingsOpen = true
        context.parent.inert = true
        if (!disposed && context.getPaused()) {
          context.settingsView.open(context.getPlayerSettings(), settingsButton)
        }
      } else if (settingsOpen) {
        settingsOpen = false
        context.parent.inert = holds > 0
      } else if (!context.getPaused()) {
        // Escape is handled in the frame tick; the overlay must never be visible before paused.
        pause(false)
      }
    },
    onHostIntent: saveAndQuit,
  })
  // mx-ui 0.11 creates these native controls with stable data-pause-action values.
  const actionButton = (action: string): Button => Result.getOrThrow(Result.fromNullishOr(
    createdButtons.find((button) => button.getAttribute('data-pause-action') === action),
    () => new Error(`mx-ui pause action is missing: ${action}`),
  ))
  const resumeButton = actionButton('resume')
  const settingsButton = actionButton('settings')
  const saveQuitButton = actionButton('save-and-quit')
  const pauseError = context.document.createElement('p')
  pauseError.setAttribute('role', 'alert')
  pauseError.setAttribute('data-pause-error', '')
  view.root.appendChild(pauseError)
  const reportError = (message: string): void => { pauseError.textContent = message }
  const clearError = (): void => reportError('')
  let relockFailedShown = false
  const unsubscribePointer = context.pointer.subscribe((next) => {
    if (next === 'Cooldown') {
      relockFailedShown = true
      reportError(RELOCK_FAILED_MESSAGE[context.getPlayerSettings().language])
    } else if (relockFailedShown && (next === 'Requesting' || next === 'Locked')) {
      relockFailedShown = false
      clearError()
    }
  })
  const pointerLockChanged: EventListener = () => {
    if (context.document.pointerLockElement === context.canvas) {
      pointerLockUsed = true
      context.pointer.send({ _tag: 'LockChanged', locked: true })
      if (context.getPaused() && !resumePending) {
        context.pointer.send({ _tag: 'ReleaseForUi' })
        context.document.exitPointerLock()
        return
      }
      if (resumePending) context.deferToFrameBoundary(finishResume)
      return
    }
    const { pauseRequested } = context.pointer.send({ _tag: 'LockChanged', locked: false })
    if (pauseRequested && context.canPause()) {
      resumePending = false
      context.deferToFrameBoundary(() => {
        if (context.document.pointerLockElement !== context.canvas) pause(true)
      })
    }
  }
  const pointerLockFailed: EventListener = (event) => {
    context.pointer.send({ _tag: 'LockError' })
    failResume(event)
  }
  const handleTab: EventListener = (event) => {
    if (disposed || holds > 0 || !context.getPaused() || context.settingsView.isOpen() || settingsOpen
      || !('code' in event) || event.code !== 'Tab') return
    const actions = [resumeButton, settingsButton, saveQuitButton]
    const first = resumeButton
    const last = saveQuitButton
    const active = context.document.activeElement
    const backwards = 'shiftKey' in event && event.shiftKey === true
    const isAction = actions.some((button) => button === active)
    if (isAction && (backwards ? active !== first : active !== last)) return
    event.preventDefault()
    event.stopPropagation()
    ;(backwards ? last : first).focus()
  }
  context.document.addEventListener('pointerlockchange', pointerLockChanged)
  context.document.addEventListener('pointerlockerror', pointerLockFailed)
  context.document.addEventListener('keydown', handleTab)
  render()
  return {
    handleEscape: () => {
      if (disposed || holds > 0) return
      // Keyboard Escape never gets here while settings is open: the dialog's
      // capture listener stops it before the input service's window listener.
      // A gamepad Escape does, and closes the dialog; its onClose calls
      // closeSettings, so the dialog and the pause view change together.
      if (context.settingsView.isOpen()) {
        context.settingsView.close()
        return
      }
      // Escape has no browser user activation. Desktop resume belongs to the native Resume click.
      if (context.getPaused() && pointerLockUsed && !settingsOpen) return
      if (!context.getPaused() && hasGameplayModal()) {
        context.deferToFrameBoundary(() => {
          if (!disposed) { closeGameplayModal(); render() }
        })
        return
      }
      if (!context.getPaused() && !context.canPause()) { render(); return }
      view.handleEscape()
    },
    closeSettings: () => {
      context.parent.inert = holds > 0
      if (settingsOpen) view.handleEscape()
      else render()
    },
    reportError,
    clearError,
    hold,
    destroy: () => {
      disposed = true
      context.document.removeEventListener('pointerlockchange', pointerLockChanged)
      context.document.removeEventListener('pointerlockerror', pointerLockFailed)
      context.document.removeEventListener('keydown', handleTab)
      unsubscribePointer()
      view.destroy()
    },
  }
}
