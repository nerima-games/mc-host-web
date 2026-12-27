import { KeyCode } from '@nerima-games/mc-kernel'
import type { InputAction } from '@nerima-games/mc-render'
import { createOnboardingGuideView, keyDisplayName, ONBOARDING_GUIDE_ACTIONS, UiMessageTextSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

import { hostGamepadButton } from '../gamepad-input'
import { advanceOnboarding, initialOnboarding, ONBOARDING_COMPLETED_KEY } from '../onboarding-progress'
import type { PlayerSettingsV1 } from '../settings'
import { onboardingFailureMessage, type OnboardingPersistenceFailure } from '../title-menu'

type GuideSample = {
  readonly nowSecs: number
  readonly position: { readonly x: number; readonly z: number }
  readonly yaw: number
  readonly pitch: number
  readonly moving: boolean
  readonly mining: boolean
  readonly inventoryOpen: boolean
  readonly paused: boolean
  readonly gamepad: boolean
}

const text = Schema.decodeUnknownSync(UiMessageTextSchema)

const GAMEPAD_BUTTON_NAMES: Partial<Record<NonNullable<ReturnType<typeof hostGamepadButton>>, string>> = {
  a: 'A',
  back: 'Back',
  rightTrigger: 'RT',
  start: 'Start',
}

const gamepadButtonName = (action: InputAction) => {
  const button = hostGamepadButton(action)
  const name = button === undefined ? undefined : GAMEPAD_BUTTON_NAMES[button]
  if (name === undefined) throw new Error(`Missing gamepad button name for ${action}`)
  return text(name)
}

export const installHostOnboardingGuide = (context: {
  readonly parent: HTMLElement
  readonly settings: () => PlayerSettingsV1
  readonly touch: boolean
}): { readonly start: () => void; readonly render: () => void; readonly sample: (sample: GuideSample) => void; readonly pauseRequested: () => void } => {
  const view = createOnboardingGuideView(document, context.parent)
  let progress = initialOnboarding()
  let previous: GuideSample | undefined
  let startedAt: number | undefined
  let pauseRequested = false
  let completionSaved = false
  let completionAttempted = false
  let started = false
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  context.parent.appendChild(status)
  const reportReadFailure = (cause: unknown): void => {
    const failure: OnboardingPersistenceFailure = { _tag: 'OnboardingPersistenceFailure', operation: 'read', cause }
    status.textContent = onboardingFailureMessage(failure)
    console.error('[mc-compose] onboarding progress could not be read', failure)
  }
  try {
    const stored = window.localStorage.getItem(ONBOARDING_COMPLETED_KEY)
    if (stored !== null && stored !== 'true') reportReadFailure(stored)
    completionSaved = stored === 'true'
  } catch (error) {
    reportReadFailure(error)
  }

  const render = (): void => {
    if (!started) {
      view.render(undefined)
      return
    }
    const settings = context.settings()
    const display = (code: string) => keyDisplayName(KeyCode(code), settings.language)
    const bindings = settings.bindings
    const displayBinding = (action: InputAction) => {
      const code = bindings[action]
      if (code === undefined) throw new Error(`Missing key binding for ${action}`)
      return display(code)
    }
    const gamepad = previous?.gamepad === true
    const pointerInput = context.touch ? 'touch' : 'keyboard'
    view.render({
      input: gamepad ? 'gamepad' : pointerInput,
      howToPlayHint: false,
      done: progress.done,
      keys: gamepad
        ? {
            look: text(settings.language === 'ja' ? '右スティック' : 'Right stick'),
            move: text(settings.language === 'ja' ? '左スティック' : 'Left stick'),
            mine: gamepadButtonName('attack'),
            inventory: gamepadButtonName('openInventory'),
            pause: gamepadButtonName('escape'),
          }
        : {
            look: text(settings.language === 'ja' ? 'マウス' : 'Mouse'),
            move: text([displayBinding('moveForward'), displayBinding('moveLeft'), displayBinding('moveBackward'), displayBinding('moveRight')].join(' ')),
            mine: displayBinding('attack'),
            inventory: displayBinding('openInventory'),
            pause: display('Escape'),
          },
      jumpKey: gamepad ? gamepadButtonName('jump') : displayBinding('jump'),
      overdue: progress.overdue,
      collapsed: completionSaved || progress.collapsed,
    })
  }

  const sample = (next: GuideSample): void => {
    if (!started || completionSaved) return
    startedAt ??= next.nowSecs
    const delta = previous === undefined ? 0 : Math.max(0, next.nowSecs - previous.nowSecs)
    const yaw = previous === undefined ? 0 : Math.atan2(Math.sin(next.yaw - previous.yaw), Math.cos(next.yaw - previous.yaw))
    const pitch = previous === undefined ? 0 : next.pitch - previous.pitch
    const moved = previous === undefined || !next.moving ? 0 : Math.hypot(next.position.x - previous.position.x, next.position.z - previous.position.z)
    const resumed = pauseRequested && previous?.paused === true && !next.paused
    if (resumed) pauseRequested = false
    const before = progress
    const gamepadChanged = next.gamepad !== (previous?.gamepad === true)
    progress = advanceOnboarding(progress, {
      elapsedSecs: next.nowSecs - startedAt,
      lookDegrees: Math.hypot(yaw, pitch) * 180 / Math.PI,
      movedBlocks: moved,
      miningSecs: next.mining && !next.paused ? delta : 0,
      inventoryOpened: next.inventoryOpen,
      resumed,
    })
    previous = next
    if (progress.collapsed && !completionAttempted) {
      completionAttempted = true
      try {
        window.localStorage.setItem(ONBOARDING_COMPLETED_KEY, 'true')
        completionSaved = true
      } catch (error) {
        console.error('[mc-compose] onboarding progress could not be saved', error)
      }
    }
    if (gamepadChanged || progress.overdue !== before.overdue || progress.collapsed !== before.collapsed ||
      ONBOARDING_GUIDE_ACTIONS.some((action) => progress.done[action] !== before.done[action])) render()
  }

  render()
  return { start: () => { started = true; render() }, render, sample, pauseRequested: () => { pauseRequested = true } }
}
