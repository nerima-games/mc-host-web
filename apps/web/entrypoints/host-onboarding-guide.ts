import { KeyCode } from '@nerima-games/mc-kernel'
import { createOnboardingGuideView, keyDisplayName, UiMessageTextSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

import { advanceOnboarding, initialOnboarding, ONBOARDING_COMPLETED_KEY } from '../onboarding-progress'
import type { PlayerSettingsV1 } from '../settings'

type GuideSample = {
  readonly nowSecs: number
  readonly position: { readonly x: number; readonly z: number }
  readonly yaw: number
  readonly pitch: number
  readonly moving: boolean
  readonly mining: boolean
  readonly inventoryOpen: boolean
  readonly paused: boolean
}

const text = Schema.decodeUnknownSync(UiMessageTextSchema)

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
  try {
    completionSaved = window.localStorage.getItem(ONBOARDING_COMPLETED_KEY) === 'true'
  } catch (error) {
    console.error('[mc-compose] onboarding progress could not be read', error)
  }

  const render = (): void => {
    if (!started) {
      view.render(undefined)
      return
    }
    const settings = context.settings()
    const display = (code: string) => keyDisplayName(KeyCode(code), settings.language)
    const bindings = settings.bindings
    view.render({
      input: context.touch ? 'touch' : 'keyboard',
      done: progress.done,
      keys: {
        look: text(settings.language === 'ja' ? 'マウス' : 'Mouse'),
        move: text([bindings['moveForward']!, bindings['moveLeft']!, bindings['moveBackward']!, bindings['moveRight']!].map(display).join(' ')),
        mine: display(bindings['attack']!),
        inventory: display(bindings['openInventory']!),
        pause: display('Escape'),
      },
      jumpKey: display(bindings['jump']!),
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
    if (progress.overdue !== before.overdue || progress.collapsed !== before.collapsed ||
      Object.keys(progress.done).some((action) => progress.done[action as keyof typeof progress.done] !== before.done[action as keyof typeof before.done])) render()
  }

  render()
  return { start: () => { started = true; render() }, render, sample, pauseRequested: () => { pauseRequested = true } }
}
