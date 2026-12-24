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
import { Schema } from 'effect'

import { namespacedKey } from '../storage-namespace'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const milliseconds = Schema.decodeUnknownSync(UiQaMillisecondsSchema)

export type HostNotificationKind = 'spawnSet' | 'reconnected' | 'travelFailed'

const LIFETIME_MS = 5000
// mx-ui shows this many at once and replaces the oldest beyond it.
const CAPACITY = 3

export type HostNotifications = {
  readonly push: (kind: HostNotificationKind) => void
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
  let pushed: ReadonlyArray<{ readonly kind: HostNotificationKind; readonly at: number }> = []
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
  const show = (kind: HostNotificationKind): void =>
    view.push({ kind, text: text(SCREEN_STRINGS[`toast.${kind}`][language]) })
  const relabel = (): void => {
    if (context.language() === language) return
    view.dispose()
    context.parent.replaceChildren()
    language = context.language()
    view = createView(language)
    const now = context.now()
    pushed = pushed.filter((notification) => now - notification.at < LIFETIME_MS)
    for (const notification of pushed) {
      replayedAt = notification.at
      show(notification.kind)
    }
    replayedAt = undefined
    view.update()
  }
  const push = (kind: HostNotificationKind): void => {
    relabel()
    pushed = [...pushed, { kind, at: context.now() }].slice(-CAPACITY)
    show(kind)
  }
  return {
    push,
    relabel,
    update: (connected) => {
      relabel()
      if (announceRejoin && connected) {
        announceRejoin = false
        push('reconnected')
      }
      view.update()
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
