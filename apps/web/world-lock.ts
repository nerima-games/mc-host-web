import { namespacedKey } from './storage-namespace'

const LOCK_PREFIX = namespacedKey('world:')

export type WorldLocks = Pick<LockManager, 'request' | 'query'>

/** Browsers expose `navigator.locks` only in a secure context. */
export const worldLocksOf = (navigator: { readonly locks?: LockManager }): WorldLocks | undefined => navigator.locks

/**
 * Marks the world as open in this tab until the returned function runs or the document goes away.
 * A world another tab already holds stays that tab's.
 */
export const holdWorldLock = (locks: WorldLocks | undefined, sessionId: string): (() => void) => {
  if (locks === undefined) return () => {}
  let release = (): void => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  void locks.request(`${LOCK_PREFIX}${sessionId}`, { ifAvailable: true }, (lock) => lock === null ? undefined : released)
    .catch((error: unknown) => console.warn('[mc-compose] the world could not be marked as open', error))
  return release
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
