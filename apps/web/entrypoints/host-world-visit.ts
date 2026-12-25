import type { StoragePort } from '@nerima-games/mc-save'
import { Effect, type Context } from 'effect'

import type { SessionMetadata } from '../session-persistence'
import { holdWorldLock, worldLocksOf } from '../world-lock'
import { closeWorldRecord, createWorldRecord, extendWorldRecord, openWorldRecord } from '../world-record'

export type HostWorldVisit = {
  /** Names a world that has no save yet, so its first save records it even when play never starts. */
  readonly create: (world: NewWorld) => void
  /** Records that play started, so a visit that never finishes is offered for recovery. */
  readonly begin: (visit: {
    readonly metadata: SessionMetadata
    readonly savedBefore: boolean
    readonly storage: Context.Context<StoragePort>
  }) => void
  /** Records the time played so far, or a world that is new, after each save of the world. */
  readonly saved: () => void
  /** Records that everything was saved. The world index never blocks leaving. */
  readonly finish: () => Promise<void>
}

type NewWorld = {
  readonly metadata: () => SessionMetadata
  readonly storage: Context.Context<StoragePort>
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
  let visit: { readonly since: number; readonly storage: Context.Context<StoragePort> } | undefined
  let unrecorded: NewWorld | undefined
  let writes = Promise.resolve()
  // One index update is a read and a write, so updates of the same row must not overlap.
  const enqueue = (write: () => Promise<void>): Promise<void> => {
    writes = writes.then(write)
      .catch((error: unknown) => console.error('[mc-compose] the world record could not be written', error))
    return writes
  }
  const addInterval = (record: typeof extendWorldRecord): Promise<void> => enqueue(async () => {
    if (visit === undefined) return
    const { since, storage } = visit
    const at = now()
    await Effect.runPromise(Effect.provide(record({ sessionId, since, now: at }), storage))
    // Only a written interval is counted; a failed one is part of the next.
    visit = { since: at, storage }
  })
  const recordCreation = (): Promise<void> => enqueue(async () => {
    if (unrecorded === undefined) return
    const { metadata, storage } = unrecorded
    await Effect.runPromise(Effect.provide(createWorldRecord({ sessionId, metadata: metadata(), now: now() }), storage))
    unrecorded = undefined
  })
  return {
    create: (world) => { unrecorded = world },
    begin: ({ metadata, savedBefore, storage }) => {
      const openedAt = now()
      unrecorded = undefined
      visit = { since: openedAt, storage }
      void enqueue(() => Effect.runPromise(Effect.provide(
        openWorldRecord({ sessionId, metadata, savedBefore, now: openedAt }),
        storage,
      )))
    },
    saved: () => { void (visit === undefined ? recordCreation() : addInterval(extendWorldRecord)) },
    finish: () => addInterval(closeWorldRecord),
  }
}
