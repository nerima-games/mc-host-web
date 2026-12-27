import { AudioVolume } from '@nerima-games/mc-audio'
import { MAX_FOV_DEGREES, MAX_RENDER_DISTANCE, MIN_FOV_DEGREES, MIN_RENDER_DISTANCE } from '@nerima-games/mc-kernel'
import type { InputAction } from '@nerima-games/mc-render'
import { applyUiLanguage, applyUiScale, createColorVisionFilterController } from '@nerima-games/mx-ui'
import { Result, Schema } from 'effect'

import {
  DEFAULT_PLAYER_SETTINGS,
  PLAYER_BINDING_ACTIONS,
  PLAYER_SETTINGS_FORMAT,
  rebindPlayerSettings,
  resetPlayerBinding,
  updatePlayerSettings,
  type PlayerBindingRejected,
  type PlayerSettingsV1,
} from './settings'

type BindableAction = Exclude<InputAction, 'escape'>

const colorFilters = new WeakMap<Document, ReturnType<typeof createColorVisionFilterController>>()

export const resolveMotion = (document: Document, preference: PlayerSettingsV1['reducedMotion']): 'full' | 'reduced' =>
  preference === 'system'
    ? (document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full')
    : preference

export const applyDisplaySettings = (document: Document, settings: PlayerSettingsV1): void => {
  document.documentElement.lang = settings.language
  Result.getOrThrow(applyUiLanguage(document.body, settings.language))
  for (const element of document.querySelectorAll<HTMLElement>('#title-screen, #hud-root, #inventory-root, #trade-root, #brewing-root, #pause-root, #settings-root, #session-onboarding')) {
    Result.getOrThrow(applyUiScale(element.style, settings.uiScale))
  }
  const fps = document.getElementById('fps-counter')
  if (fps !== null) fps.hidden = !settings.showFps
  const canvas = document.getElementById('game-canvas')
  if (canvas !== null) {
    let filter = colorFilters.get(document)
    if (filter === undefined) {
      filter = createColorVisionFilterController(document.body, canvas)
      colorFilters.set(document, filter)
    }
    Result.getOrThrow(filter.apply(settings.colorVisionCorrection))
  }
}

export type SettingsView = {
  readonly open: (settings: PlayerSettingsV1, returnFocus: HTMLElement) => void
  readonly close: () => void
  readonly isOpen: () => boolean
  readonly settings: () => PlayerSettingsV1
  // Shows `settings` without publishing them, for a host that takes the
  // session back to its saved settings after a failed write.
  readonly replaceSettings: (settings: PlayerSettingsV1) => void
  readonly refreshPersistence: () => void
  readonly reportPersistenceSaved: () => void
  readonly reportPersistenceError: (message: string) => void
  readonly clearPersistenceError: () => void
  // The stored settings could not be read, so the dialog shows defaults and
  // the next successful save replaces the stored record. The warning is shown
  // on every open until reportPersistenceSaved reports that replacement.
  readonly reportLoadFailure: () => void
  // A write succeeded, so the unreadable record is gone even when a newer
  // write is still pending or later fails; the load warning no longer applies.
  readonly reportStoredRecordReplaced: () => void
  readonly dispose: () => void
}

export const PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE =
  'Saved settings could not be read. Changing a setting will replace them.'

const ACTION_LABELS: Readonly<Record<BindableAction, string>> = {
  moveForward: 'Move forward',
  moveBackward: 'Move backward',
  moveLeft: 'Move left',
  moveRight: 'Move right',
  jump: 'Jump',
  sneak: 'Sneak',
  sprint: 'Sprint',
  openInventory: 'Inventory',
  openChat: 'Chat',
  attack: 'Attack',
  use: 'Use',
  pickBlock: 'Pick block',
  hotbarSlot1: 'Hotbar 1',
  hotbarSlot2: 'Hotbar 2',
  hotbarSlot3: 'Hotbar 3',
  hotbarSlot4: 'Hotbar 4',
  hotbarSlot5: 'Hotbar 5',
  hotbarSlot6: 'Hotbar 6',
  hotbarSlot7: 'Hotbar 7',
  hotbarSlot8: 'Hotbar 8',
  hotbarSlot9: 'Hotbar 9',
}

// The volume sliders are range inputs with min 0 and max 100, and the browser
// sanitizes a range input's value to a number within [min, max]. Dividing by
// 100 therefore always lands in [0, 1], which AudioVolume accepts; a failure
// means the slider markup lost those bounds.
const sliderVolume = (slider: HTMLInputElement): AudioVolume => Result.getOrThrowWith(
  AudioVolume.result(Number(slider.value) / 100),
  (error) => new Error(`settings volume slider outside the AudioVolume range: ${error.message}`),
)

const rejectionText = (rejection: PlayerBindingRejected): string =>
  rejection.reason === 'blank-key'
    ? `${ACTION_LABELS[rejection.action]} was not changed: the key has no code.`
    : `${ACTION_LABELS[rejection.action]} was not changed: ${rejection.code} is reserved.`

const focusableElements = (root: HTMLElement): ReadonlyArray<HTMLElement> =>
  [...root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled])')]

export const createSettingsView = (
  document: Document,
  root: HTMLElement,
  options: {
    readonly onChange: (settings: PlayerSettingsV1) => void
    readonly onClose: () => void
    readonly shouldRender?: (() => boolean) | undefined
    /** Adds a section after the player settings and returns what to run each time the dialog opens. */
    readonly mountSection?: ((parent: HTMLElement) => () => void) | undefined
  },
): SettingsView => {
  root.innerHTML = `
    <section class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header class="settings-header">
        <div><p class="settings-eyebrow">Player preferences</p><h1 id="settings-title">Settings</h1></div>
        <button type="button" data-settings-close aria-label="Close settings">Close</button>
      </header>
      <div class="settings-grid">
        <fieldset><legend>Controls</legend>
          <label class="settings-range">Render distance <output data-render-distance-output></output>
            <input data-render-distance type="range" min="${MIN_RENDER_DISTANCE}" max="${MAX_RENDER_DISTANCE}" step="1" />
          </label>
          <label class="settings-range">Look sensitivity <output data-sensitivity-output></output>
            <input data-sensitivity type="range" min="10" max="300" step="5" />
          </label>
          <div class="binding-list" data-binding-list></div>
          <button type="button" data-reset-bindings>Reset key bindings</button>
        </fieldset>
        <fieldset><legend>Display &amp; accessibility</legend>
          <label class="settings-range">Field of view <output data-fov-output></output>
            <input data-fov type="range" min="${MIN_FOV_DEGREES}" max="${MAX_FOV_DEGREES}" step="1" />
          </label>
          <label><input data-view-bobbing type="checkbox" /> View bobbing</label>
          <label>Language <select data-language><option value="ja">日本語</option><option value="en">English</option></select></label>
          <label>UI scale <select data-ui-scale><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option></select></label>
          <label>Color vision <select data-color-vision><option value="off">Off</option><option value="protanopia">Protanopia</option><option value="deuteranopia">Deuteranopia</option><option value="tritanopia">Tritanopia</option></select></label>
          <label>Reduced motion <select data-reduced-motion><option value="system">システムの設定に従う</option><option value="reduced">低減する</option><option value="full">低減しない</option></select></label>
          <label><input data-show-fps type="checkbox" /> Show FPS</label>
          <label>Graphics <select data-graphics-quality><option value="" disabled>Automatic</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="ultra">Ultra</option></select></label>
          <label><input data-adjust-graphics type="checkbox" /> Adjust graphics automatically</label>
        </fieldset>
        <fieldset><legend>Audio &amp; captions</legend>
          <label><input data-audio-enabled type="checkbox" /> Audio enabled</label>
          <label class="settings-range">Master volume <output data-master-output></output>
            <input data-master type="range" min="0" max="100" step="1" />
          </label>
          <label class="settings-range">SFX volume <output data-sfx-output></output>
            <input data-sfx type="range" min="0" max="100" step="1" />
          </label>
          <label><input data-captions-enabled type="checkbox" /> Sound captions</label>
        </fieldset>
      </div>
      <p class="settings-status" data-settings-status role="status" aria-live="polite"></p>
      <p class="settings-error" data-settings-error role="alert" aria-live="assertive"></p>
    </section>`
  root.hidden = true

  const required = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector)
    if (element === null) throw new Error(`settings view missing ${selector}`)
    return element
  }
  const renderDistance = required<HTMLInputElement>('[data-render-distance]')
  const renderDistanceOutput = required<HTMLOutputElement>('[data-render-distance-output]')
  const sensitivity = required<HTMLInputElement>('[data-sensitivity]')
  const sensitivityOutput = required<HTMLOutputElement>('[data-sensitivity-output]')
  const fov = required<HTMLInputElement>('[data-fov]')
  const fovOutput = required<HTMLOutputElement>('[data-fov-output]')
  const viewBobbing = required<HTMLInputElement>('[data-view-bobbing]')
  const master = required<HTMLInputElement>('[data-master]')
  const masterOutput = required<HTMLOutputElement>('[data-master-output]')
  const sfx = required<HTMLInputElement>('[data-sfx]')
  const sfxOutput = required<HTMLOutputElement>('[data-sfx-output]')
  const audioEnabled = required<HTMLInputElement>('[data-audio-enabled]')
  const captionsEnabled = required<HTMLInputElement>('[data-captions-enabled]')
  const language = required<HTMLSelectElement>('[data-language]')
  const uiScale = required<HTMLSelectElement>('[data-ui-scale]')
  const colorVision = required<HTMLSelectElement>('[data-color-vision]')
  const reducedMotion = required<HTMLSelectElement>('[data-reduced-motion]')
  const showFps = required<HTMLInputElement>('[data-show-fps]')
  const graphicsQuality = required<HTMLSelectElement>('[data-graphics-quality]')
  const adaptiveQuality = required<HTMLInputElement>('[data-adjust-graphics]')
  const bindingList = required<HTMLElement>('[data-binding-list]')
  const status = required<HTMLElement>('[data-settings-status]')
  const persistenceError = required<HTMLElement>('[data-settings-error]')
  const closeButton = required<HTMLButtonElement>('[data-settings-close]')
  const openSection = options.mountSection?.(required<HTMLElement>('.settings-grid'))
  let current = DEFAULT_PLAYER_SETTINGS
  let returnFocus: HTMLElement | undefined
  let capturing: BindableAction | undefined
  let loadFailed = false
  let saveError: string | undefined
  let pendingSettingsRender = false

  // A save failure is the newer and more specific problem, so it takes the
  // alert while present; the load warning returns once it is cleared.
  const renderPersistenceError = (): void => {
    if (options.shouldRender?.() === false) return
    if (saveError !== undefined) persistenceError.textContent = saveError
    else persistenceError.textContent = loadFailed ? PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE : ''
  }

  const publish = (next: PlayerSettingsV1): void => {
    current = next
    render()
    options.onChange(next)
  }

  // Every control is bounded by its markup: the browser sanitizes a range
  // input's value into [min, max] (sensitivity 10-300 is 0.1-3, the volumes
  // 0-100 are 0-1, the field of view is mc-kernel's range) and a checkbox yields a boolean, all of which
  // updatePlayerSettings accepts. A failure means the markup lost those bounds.
  const publishControl = (patch: Partial<Omit<PlayerSettingsV1, 'bindings'>>): void => {
    publish(Result.getOrThrowWith(
      updatePlayerSettings(current, patch),
      (error) => new Error(`settings control produced an invalid value: ${error.message}`),
    ))
  }

  const publishSelection = (patch: Record<string, unknown>): void => {
    const decoded = Schema.decodeUnknownResult(PLAYER_SETTINGS_FORMAT.schema)({ ...current, ...patch })
    if (Result.isSuccess(decoded)) publish(decoded.success)
  }

  const renderBindings = (): void => {
    bindingList.replaceChildren(...PLAYER_BINDING_ACTIONS.map((action) => {
      const row = document.createElement('div')
      row.className = 'binding-row'
      const label = document.createElement('span')
      label.textContent = ACTION_LABELS[action]
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset['bindingAction'] = action
      button.setAttribute('aria-label', `Change ${ACTION_LABELS[action]} key`)
      button.setAttribute('aria-pressed', String(capturing === action))
      button.textContent = capturing === action ? 'Press a key...' : current.bindings[action] ?? 'Unbound'
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.dataset['resetBinding'] = action
      reset.setAttribute('aria-label', `Reset ${ACTION_LABELS[action]} key`)
      reset.textContent = 'Reset'
      reset.hidden = current.bindings[action] === DEFAULT_PLAYER_SETTINGS.bindings[action]
      row.append(label, reset, button)
      return row
    }))
  }

  const focusBinding = (action: BindableAction): void => {
    required<HTMLButtonElement>(`[data-binding-action="${action}"]`).focus()
  }

  const render = (): void => {
    renderDistance.value = String(current.renderDistance ?? MIN_RENDER_DISTANCE)
    renderDistanceOutput.value = current.renderDistance === undefined ? 'Automatic' : String(current.renderDistance)
    sensitivity.value = String(Math.round(current.sensitivity * 100))
    sensitivityOutput.value = `${Math.round(current.sensitivity * 100)}%`
    fov.value = String(current.fovDegrees)
    fovOutput.value = `${Math.round(current.fovDegrees)}°`
    viewBobbing.checked = current.viewBobbing
    master.value = String(Math.round(current.masterVolume * 100))
    masterOutput.value = `${Math.round(current.masterVolume * 100)}%`
    sfx.value = String(Math.round(current.sfxVolume * 100))
    sfxOutput.value = `${Math.round(current.sfxVolume * 100)}%`
    audioEnabled.checked = current.audioEnabled
    captionsEnabled.checked = current.captionsEnabled
    language.value = current.language
    uiScale.value = String(current.uiScale)
    colorVision.value = current.colorVisionCorrection
    reducedMotion.value = current.reducedMotion
    showFps.checked = current.showFps
    graphicsQuality.value = current.graphicsQuality ?? ''
    adaptiveQuality.checked = current.adaptiveQuality
    renderBindings()
  }

  const applyBinding = (action: BindableAction, rebound: ReturnType<typeof rebindPlayerSettings>): void => {
    capturing = undefined
    if (Result.isFailure(rebound)) {
      status.textContent = rejectionText(rebound.failure)
      renderBindings()
    } else {
      const code = rebound.success[action]
      const conflicting = PLAYER_BINDING_ACTIONS.find(
        (candidate) => candidate !== action && current.bindings[candidate] === code,
      )
      status.textContent = conflicting === undefined
        ? `${ACTION_LABELS[action]} set to ${code}.`
        : `${ACTION_LABELS[action]} and ${ACTION_LABELS[conflicting]} swapped.`
      publish({ ...current, bindings: rebound.success })
    }
    focusBinding(action)
  }

  bindingList.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const resetting = target.closest<HTMLButtonElement>('[data-reset-binding]')?.dataset['resetBinding']
    const resetAction = PLAYER_BINDING_ACTIONS.find((candidate) => candidate === resetting)
    if (resetAction !== undefined) {
      applyBinding(resetAction, resetPlayerBinding(current.bindings, resetAction))
      return
    }
    const button = target.closest<HTMLButtonElement>('[data-binding-action]')
    const action = PLAYER_BINDING_ACTIONS.find((candidate) => candidate === button?.dataset['bindingAction'])
    if (action === undefined) return
    capturing = action
    status.textContent = `Press a key for ${ACTION_LABELS[action]}. Escape cancels, Delete restores the default.`
    renderBindings()
    focusBinding(action)
  })

  renderDistance.addEventListener('input', () => publishControl({ renderDistance: Number(renderDistance.value) }))
  sensitivity.addEventListener('input', () => publishControl({ sensitivity: Number(sensitivity.value) / 100 }))
  fov.addEventListener('input', () => publishControl({ fovDegrees: Number(fov.value) }))
  viewBobbing.addEventListener('change', () => publishControl({ viewBobbing: viewBobbing.checked }))
  master.addEventListener('input', () => publishControl({ masterVolume: sliderVolume(master) }))
  sfx.addEventListener('input', () => publishControl({ sfxVolume: sliderVolume(sfx) }))
  audioEnabled.addEventListener('change', () => publishControl({ audioEnabled: audioEnabled.checked }))
  captionsEnabled.addEventListener('change', () => publishControl({ captionsEnabled: captionsEnabled.checked }))
  language.addEventListener('change', () => publishSelection({ language: language.value }))
  uiScale.addEventListener('change', () => publishSelection({ uiScale: Number(uiScale.value) }))
  colorVision.addEventListener('change', () => publishSelection({ colorVisionCorrection: colorVision.value }))
  reducedMotion.addEventListener('change', () => publishSelection({ reducedMotion: reducedMotion.value }))
  showFps.addEventListener('change', () => publishControl({ showFps: showFps.checked }))
  graphicsQuality.addEventListener('change', () => publishSelection({ graphicsQuality: graphicsQuality.value }))
  adaptiveQuality.addEventListener('change', () => publishControl({ adaptiveQuality: adaptiveQuality.checked }))
  required('[data-reset-bindings]').addEventListener('click', () => {
    capturing = undefined
    status.textContent = 'Key bindings reset.'
    publish({ ...current, bindings: { ...DEFAULT_PLAYER_SETTINGS.bindings } })
  })

  const close = (): void => {
    if (root.hidden) return
    capturing = undefined
    root.hidden = true
    options.onClose()
    returnFocus?.focus()
  }
  closeButton.addEventListener('click', close)

  const handleDocumentKeydown = (event: KeyboardEvent): void => {
    if (root.hidden) return
    if (capturing !== undefined) {
      if (event.code === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        const action = capturing
        capturing = undefined
        status.textContent = 'Key capture cancelled.'
        renderBindings()
        focusBinding(action)
        return
      }
      if (event.code === 'Tab') return
      event.preventDefault()
      event.stopImmediatePropagation()
      applyBinding(capturing, event.code === 'Delete'
        ? resetPlayerBinding(current.bindings, capturing)
        : rebindPlayerSettings(current.bindings, capturing, event.code))
      return
    }
    if (event.code === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      close()
      return
    }
    if (event.code !== 'Tab') return
    const focusable = focusableElements(root)
    const first = focusable[0]
    const last = focusable.at(-1)
    if (first === undefined || last === undefined) return
    if ((!event.shiftKey && document.activeElement === last)
      || (event.shiftKey && document.activeElement === first)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    }
  }
  document.addEventListener('keydown', handleDocumentKeydown, true)

  return {
    open: (settings, nextReturnFocus) => {
      current = settings
      returnFocus = nextReturnFocus
      capturing = undefined
      status.textContent = ''
      saveError = undefined
      renderPersistenceError()
      render()
      openSection?.()
      root.hidden = false
      closeButton.focus()
    },
    close,
    isOpen: () => !root.hidden,
    settings: () => current,
    replaceSettings: (settings) => {
      current = settings
      if (options.shouldRender?.() === false) pendingSettingsRender = true
      else render()
    },
    refreshPersistence: () => {
      if (pendingSettingsRender) { pendingSettingsRender = false; render() }
      renderPersistenceError()
    },
    reportPersistenceSaved: () => {
      loadFailed = false
      saveError = undefined
      renderPersistenceError()
    },
    reportPersistenceError: (message) => {
      saveError = message
      renderPersistenceError()
    },
    clearPersistenceError: () => {
      saveError = undefined
      renderPersistenceError()
    },
    reportStoredRecordReplaced: () => {
      loadFailed = false
      renderPersistenceError()
    },
    reportLoadFailure: () => {
      loadFailed = true
      renderPersistenceError()
    },
    dispose: () => {
      document.removeEventListener('keydown', handleDocumentKeydown, true)
    },
  }
}
