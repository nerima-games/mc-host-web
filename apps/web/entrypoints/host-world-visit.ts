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
  readonly quiesce: () => Promise<void>
  /** True once the page gave the world up: what it holds may be older than the save. */
  readonly superseded: () => boolean
  readonly beforeRelease: (callback: () => void) => void
  readonly drainWith: (callback: () => Promise<void>) => void
  readonly dispose: () => Promise<void>
  readonly adoptionStorage: (storage: StorageService) => StorageService
}

type NewWorld = {
  readonly metadata: () => SessionMetadata
  readonly storage: Context.Context<StoragePort>
}

export const createHostWorldVisit = (context: {
  readonly window: Pick<Window, 'addEventListener' | 'removeEventListener' | 'location'>
  readonly sessionId: string
  /** Gives up the lock this tab entered the world with. */
  readonly releaseWorld: () => Promise<void>
  readonly retainPageLifecycle?: () => boolean
  readonly now?: () => number
}): HostWorldVisit => {
  const { sessionId, now = Date.now } = context
  // The title loads before a closed page's lock is reclaimed, so the page gives it up itself.
  let beforeRelease: (() => void) | undefined
  let drainSave: (() => Promise<void>) | undefined
  let superseded = false
  let pending = 0
  let pendingDrained: Promise<void> = Promise.resolve()
  let resolvePending = (): void => {}
  let closing: Promise<void> | undefined
  let ending = false
  let preservePageShow = false
  let disposing = false
  let recordPending = 0
  let indexClosing = false
  let writes = Promise.resolve()
  const protectWrite = (write: () => Effect.Effect<void, StorageError>): Effect.Effect<void, StorageError> =>
    Effect.uninterruptible(Effect.suspend(() => {
      if (superseded || ending) return Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'the page gave the world up to other tabs' }))
      if (pending === 0) pendingDrained = new Promise((resolve) => { resolvePending = resolve })
      pending += 1
      return Effect.suspend(write).pipe(Effect.ensuring(Effect.sync(() => {
        pending -= 1
        if (pending === 0) resolvePending()
      })))
    }))
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing
    ending = true
    try {
      const save = drainSave?.()
      const release = (): Promise<void> => {
        superseded = true
        return context.releaseWorld()
      }
      const finish = (): Promise<void> => {
        indexClosing = true
        const waits = [recordPending === 0 ? undefined : writes, pending === 0 ? undefined : pendingDrained]
          .filter((wait): wait is Promise<void> => wait !== undefined)
        return waits.length === 0 ? release() : Promise.all(waits).then(release)
      }
      closing = save === undefined ? finish() : save.then(finish)
    } catch (error: unknown) {
      closing = Promise.reject(error)
    }
    return closing
  }
  const pageHidden = (event: PageTransitionEvent): void => {
    if (superseded) { if (event.persisted) preservePageShow = true; return }
    preservePageShow = event.persisted
    try { beforeRelease?.() } finally {
      superseded = true
      void close().catch((error: unknown) => console.error('[mc-compose] the world could not be released', error))
    }
  }
  const pageShown = (event: PageTransitionEvent): void => {
    if (!event.persisted || !preservePageShow) return
    superseded = true
    context.window.removeEventListener('pageshow', pageShown)
    context.window.location.reload()
  }
  context.window.addEventListener('pagehide', pageHidden)
  context.window.addEventListener('pageshow', pageShown)
  let visit: { readonly since: number; readonly storage: Context.Context<StoragePort> } | undefined
  let unrecorded: NewWorld | undefined
  // One index update is a read and a write, so updates of the same row must not overlap.
  const enqueue = (write: () => Promise<void>): Promise<void> => {
    if (superseded || indexClosing) return writes
    recordPending += 1
    writes = writes.then(write)
      .catch((error: unknown) => console.error('[mc-compose] the world record could not be written', error))
      .finally(() => { recordPending -= 1 })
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
    create: (world) => { if (!superseded && !indexClosing) unrecorded = world },
    begin: ({ metadata, savedBefore, storage }) => {
      if (superseded || indexClosing) return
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
    quiesce: () => { indexClosing = true; return writes },
    superseded: () => superseded,
    beforeRelease: (callback) => { beforeRelease = callback },
    drainWith: (callback) => {
      drainSave = callback
      if (superseded) void callback().catch((error: unknown) => console.error('[mc-compose] the save could not be stopped', error))
    },
    dispose: () => {
      const completion = close()
      if (!disposing) {
        disposing = true
        const removeListeners = (): void => {
          if (context.retainPageLifecycle?.()) return
          context.window.removeEventListener('pagehide', pageHidden)
          if (!preservePageShow) context.window.removeEventListener('pageshow', pageShown)
        }
        void completion.then(removeListeners, () => {})
      }
      return completion
    },
    adoptionStorage: (storage) => ({
      ...storage,
      get: (key) => Effect.suspend(() => superseded || ending
        ? Effect.fail(new StorageError({ operation: 'get', cause: 'the page gave the world up to other tabs' }))
        : storage.get(key)),
      commitBatch: (mutations) => protectWrite(() => storage.commitBatch(mutations)),
      put: (key, value) => protectWrite(() => storage.put(key, value)),
      remove: (key) => protectWrite(() => storage.remove(key)),
    }),
  }
}
