import type { WorldLocks } from '../../apps/web/world-lock'

/** The lock manager one origin's tabs share: a request waits its turn until its signal aborts. */
export const makeWorldLocks = (): { readonly held: Set<string>; readonly locks: WorldLocks } => {
  const held = new Set<string>()
  const waiting = new Map<string, Array<() => void>>()
  const release = (name: string): void => {
    held.delete(name)
    waiting.get(name)?.shift()?.()
  }
  const granted = (name: string, signal: AbortSignal | undefined): Promise<void> => new Promise((resolve, reject) => {
    const queue = waiting.get(name) ?? []
    waiting.set(name, queue)
    queue.push(resolve)
    signal?.addEventListener('abort', () => {
      const index = queue.indexOf(resolve)
      if (index === -1) return
      queue.splice(index, 1)
      reject(signal.reason)
    })
  })
  const request = (async (
    name: string,
    { ifAvailable, signal }: LockOptions,
    callback: (lock: Lock | null) => unknown,
  ) => {
    if (held.has(name)) {
      if (ifAvailable === true) return callback(null)
      await granted(name, signal)
    }
    held.add(name)
    try {
      return await callback({ name, mode: 'exclusive' })
    } finally {
      release(name)
    }
  }) as LockManager['request']
  const locks: WorldLocks = {
    request,
    query: async () => ({ held: [...held].map((name) => ({ name, mode: 'exclusive' as const })), pending: [] }),
  }
  return { held, locks }
}
