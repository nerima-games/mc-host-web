import { namespacedKey } from './storage-namespace'

const LOCK_PREFIX = namespacedKey('world:')

/** The `loadError` query value that sends a player to the title because another tab has the world open. */
export const WORLD_IN_USE_LOAD_ERROR = 'world-in-use'

export type WorldLocks = Pick<LockManager, 'request' | 'query'>

/** Browsers expose `navigator.locks` only in a secure context. */
export const worldLocksOf = (navigator: { readonly locks?: LockManager }): WorldLocks | undefined => navigator.locks

/** A reloaded page can ask before the browser has taken the lock back from the page it replaces. */
const LOCK_HANDOVER_MS = 3_000

/**
 * Marks the world as open in this tab until the returned function runs or the document goes away.
 * Resolves with `undefined` when another tab keeps the world open. Where the browser cannot lock
 * at all, every world counts as free, as it does on the title.
 */
export const holdWorldLock = (
  locks: WorldLocks | undefined,
  sessionId: string,
): Promise<(() => void) | undefined> => {
  if (locks === undefined) return Promise.resolve(() => {})
  let release = (): void => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  const signal = AbortSignal.timeout(LOCK_HANDOVER_MS)
  return new Promise((resolve) => {
    locks.request(`${LOCK_PREFIX}${sessionId}`, { signal }, () => {
      resolve(release)
      return released
    }).catch((error: unknown) => {
      if (signal.aborted) {
        resolve(undefined)
        return
      }
      console.warn('[mc-compose] the world could not be marked as open', error)
      resolve(release)
    })
  })
}

export const readWorldsOpenElsewhere = async (locks: WorldLocks | undefined): Promise<ReadonlySet<string>> => {
  if (locks === undefined) return new Set()
  try {
    const { held = [] } = await locks.query()
    return new Set(held.flatMap(({ name }) =>
      name !== undefined && name.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : []))
  } catch (error: unknown) {
    console.warn('[mc-compose] worlds open in other tabs could not be read', error)
    return new Set()
  }
}

/** Runs `task` while no other tab can open the world; `false` when one already has it open. */
export const withClosedWorld = async (
  locks: WorldLocks | undefined,
  sessionId: string,
  task: () => Promise<void>,
): Promise<boolean> => {
  if (locks === undefined) {
    await task()
    return true
  }
  return locks.request(`${LOCK_PREFIX}${sessionId}`, { ifAvailable: true }, async (lock) => {
    if (lock === null) return false
    await task()
    return true
  })
}
