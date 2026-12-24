import type { StoragePort } from '@nerima-games/mc-save'
import { Effect, type Context } from 'effect'

import type { SessionMetadata } from '../session-persistence'
import { holdWorldLock, worldLocksOf } from '../world-lock'
import { closeWorldRecord, openWorldRecord } from '../world-record'

export type HostWorldVisit = {
  /** Records that play started, so a visit that never finishes is offered for recovery. */
  readonly begin: (metadata: SessionMetadata, storage: Context.Context<StoragePort>) => void
  /** Records that everything was saved. The world index never blocks leaving. */
  readonly finish: () => Promise<void>
}

export const createHostWorldVisit = (context: {
  readonly window: Pick<Window, 'addEventListener' | 'navigator'>
  readonly sessionId: string
  readonly now?: () => number
}): HostWorldVisit => {
  const { sessionId, now = Date.now } = context
  // The title loads before a closed page's lock is reclaimed, so the page gives it up itself.
  let release = holdWorldLock(worldLocksOf(context.window.navigator), sessionId)
  context.window.addEventListener('pagehide', () => release())
  context.window.addEventListener('pageshow', (event) => {
    if (event.persisted) release = holdWorldLock(worldLocksOf(context.window.navigator), sessionId)
  })
  let visit: { readonly openedAt: number; readonly storage: Context.Context<StoragePort>; readonly opened: Promise<void> } | undefined
  const record = (effect: Effect.Effect<void, unknown, StoragePort>, storage: Context.Context<StoragePort>): Promise<void> =>
    Effect.runPromise(Effect.provide(effect, storage))
      .catch((error: unknown) => console.error('[mc-compose] the world record could not be written', error))
  return {
    begin: (metadata, storage) => {
      const openedAt = now()
      visit = { openedAt, storage, opened: record(openWorldRecord({ sessionId, metadata, now: openedAt }), storage) }
    },
    finish: async () => {
      if (visit === undefined) return
      const { openedAt, storage, opened } = visit
      const closedAt = now()
      // A second attempt to leave adds only the time since this one.
      visit = { ...visit, openedAt: closedAt }
      await opened
      await record(closeWorldRecord({ sessionId, openedAt, now: closedAt }), storage)
    },
  }
}
