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

export type HostNotifications = {
  readonly push: (kind: HostNotificationKind) => void
  /** Once per animation frame, paused or not: expires the visible notifications. */
  readonly update: () => void
  readonly dispose: () => void
}

export const createHostNotifications = (context: {
  readonly factory: DomElementFactory
  readonly createHoverElement: () => DomHoverElement
  readonly parent: DomElement
  readonly language: () => UiLanguage
  readonly now: () => number
}): HostNotifications => {
  const view = createNotificationView(context.factory, context.parent, {
    createHoverElement: context.createHoverElement,
    clock: () => milliseconds(context.now()),
    language: context.language(),
  })
  return {
    push: (kind) => view.push({ kind, text: text(SCREEN_STRINGS[`toast.${kind}`][context.language()]) }),
    update: view.update,
    dispose: view.dispose,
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
