import {
  createNotificationView,
  SCREEN_STRINGS,
  UiMessageTextSchema,
  UiQaMillisecondsSchema,
  type DomElement,
  type DomElementFactory,
  type DomHoverElement,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import type { DomainEvent, DomainEventBusApi } from '@nerima-games/mc-sim'
import { Effect, Schema } from 'effect'

import { namespacedKey } from '../storage-namespace'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const milliseconds = Schema.decodeUnknownSync(UiQaMillisecondsSchema)

export type HostNotificationKind = 'spawnSet' | 'reconnected' | 'travelFailed'

const LIFETIME_MS = 5000

export type HostNotifications = {
  readonly push: (kind: HostNotificationKind) => void
  /** Announces the unlocked advancements and the level-ups published on `bus`; mx-ui picks which level-ups. */
  readonly observeBus: (bus: DomainEventBusApi) => DomainEventBusApi
  /**
   * Once per animation frame, paused or not: expires the visible notifications, and announces
   * a rejoin the first time the multiplayer handshake is complete.
   */
  readonly update: (connected: boolean) => void
  /** Redraws the visible notifications when the language has changed. */
  readonly relabel: () => void
  readonly dispose: () => void
}

export const createHostNotifications = (context: {
  readonly factory: DomElementFactory
  readonly createHoverElement: () => DomHoverElement
  /** Holds nothing but the notification view, which is replaced on a language change. */
  readonly parent: DomElement & { readonly replaceChildren: () => void }
  readonly language: () => UiLanguage
  readonly now: () => number
  /** This boot follows a rejoin. */
  readonly rejoined: boolean
}): HostNotifications => {
  let pushed: ReadonlyArray<{ readonly show: () => void; readonly at: number; readonly event: DomainEvent | undefined }> = []
  // Set while redrawing, so that a redrawn notification keeps the time it has left.
  let replayedAt: number | undefined
  let announceRejoin = context.rejoined
  const createView = (language: UiLanguage) => createNotificationView(context.factory, context.parent, {
    createHoverElement: context.createHoverElement,
    clock: () => milliseconds(replayedAt ?? context.now()),
    language,
  })
  let language = context.language()
  let view = createView(language)
  const updateView = (): void => {
    const waiting = view.pendingAchievements()
    view.update()
    const pending = view.pendingAchievements()
    const promoted = waiting.filter((event) => !pending.includes(event))
    if (promoted.length === 0) return
    const now = context.now()
    pushed = pushed.filter(({ event }) => !promoted.some((item) => item === event))
    for (const event of promoted) pushed = [...pushed, { show: () => view.event(event), at: now, event }]
  }
  const show = (kind: HostNotificationKind): void =>
    view.push({ kind, text: text(SCREEN_STRINGS[`toast.${kind}`][language]) })
  const relabel = (): void => {
    if (context.language() === language) return
    const pending = view.pendingAchievements()
    view.dispose()
    context.parent.replaceChildren()
    language = context.language()
    view = createView(language)
    const now = context.now()
    pushed = pushed.filter((notification) => now - notification.at < LIFETIME_MS && !pending.some((event) => event === notification.event))
    for (const notification of pushed) {
      replayedAt = notification.at
      notification.show()
    }
    replayedAt = undefined
    for (const event of pending) {
      const show = (): void => view.event(event)
      pushed = [...pushed, { show, at: now, event }]
      show()
    }
    updateView()
  }
  const announce = (showNow: () => void, event?: DomainEvent): void => {
    relabel()
    updateView()
    const now = context.now()
    pushed = [...pushed.filter(({ at }) => now - at < LIFETIME_MS), { show: showNow, at: now, event }]
    showNow()
  }
  const announceEvent = (event: DomainEvent): void => {
    if (event._tag === 'AchievementUnlocked' || event._tag === 'LevelUp') announce(() => view.event(event), event)
  }
  const push = (kind: HostNotificationKind): void => {
    announce(() => show(kind))
  }
  return {
    push,
    observeBus: (bus) => ({
      ...bus,
      publish: (event) => bus.publish(event).pipe(Effect.tap(() => Effect.sync(() => announceEvent(event)))),
    }),
    relabel,
    update: (connected) => {
      relabel()
      if (announceRejoin && connected) {
        announceRejoin = false
        push('reconnected')
      }
      updateView()
    },
    dispose: () => view.dispose(),
  }
}

const REJOIN_MARK = namespacedKey('rejoining')

// Rejoining reloads the page, so the next boot learns of it from session storage.
// Storage can be blocked; the notification is then skipped and the rejoin proceeds.
export const markRejoin = (storage: () => Pick<Storage, 'setItem'>): void => {
  try {
    storage().setItem(REJOIN_MARK, 'true')
  } catch (error: unknown) {
    console.warn('[mc-compose] the reconnect notification is unavailable', error)
  }
}

/** Reads and clears the mark, so a boot that fails to join does not leave it for a later one. */
export const takeRejoinMark = (storage: () => Pick<Storage, 'getItem' | 'removeItem'>): boolean => {
  try {
    const marked = storage().getItem(REJOIN_MARK) !== null
    storage().removeItem(REJOIN_MARK)
    return marked
  } catch (error: unknown) {
    console.warn('[mc-compose] the reconnect notification is unavailable', error)
    return false
  }
}
