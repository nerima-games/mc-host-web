import { StorageError, type StoragePort, type StorageService } from '@nerima-games/mc-save'
import { Effect, type Context } from 'effect'

import type { SessionMetadata } from '../session-persistence'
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
  /** True once the page gave the world up: what it holds may be older than the save. */
  readonly superseded: () => boolean
  readonly beforeRelease: (callback: () => void) => void
  readonly adoptionStorage: (storage: StorageService) => StorageService
}

type NewWorld = {
  readonly metadata: () => SessionMetadata
  readonly storage: Context.Context<StoragePort>
}

export const createHostWorldVisit = (context: {
  readonly window: Pick<Window, 'addEventListener' | 'location'>
  readonly sessionId: string
  /** Gives up the lock this tab entered the world with. */
  readonly releaseWorld: () => void
  readonly now?: () => number
}): HostWorldVisit => {
  const { sessionId, now = Date.now } = context
  // The title loads before a closed page's lock is reclaimed, so the page gives it up itself.
  let beforeRelease: (() => void) | undefined
  let superseded = false
  let pending = 0
  let released = false
  const releaseWhenSettled = (): void => {
    if (superseded && pending === 0 && !released) {
      released = true
      context.releaseWorld()
    }
  }
  const protectWrite = (write: () => Effect.Effect<void, StorageError>): Effect.Effect<void, StorageError> =>
    Effect.uninterruptible(Effect.suspend(() => {
      if (superseded) return Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'the page gave the world up to other tabs' }))
      pending += 1
      return Effect.suspend(write).pipe(Effect.ensuring(Effect.sync(() => {
        pending -= 1
        releaseWhenSettled()
      })))
    }))
  context.window.addEventListener('pagehide', () => {
    try { beforeRelease?.() } finally {
      superseded = true
      releaseWhenSettled()
    }
  })
  context.window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    superseded = true
    context.window.location.reload()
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
    superseded: () => superseded,
    beforeRelease: (callback) => { beforeRelease = callback },
    adoptionStorage: (storage) => ({
      ...storage,
      get: (key) => Effect.suspend(() => superseded
        ? Effect.fail(new StorageError({ operation: 'get', cause: 'the page gave the world up to other tabs' }))
        : storage.get(key)),
      commitBatch: (mutations) => protectWrite(() => storage.commitBatch(mutations)),
      put: (key, value) => protectWrite(() => storage.put(key, value)),
      remove: (key) => protectWrite(() => storage.remove(key)),
    }),
  }
}
