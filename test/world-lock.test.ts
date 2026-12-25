import { describe, expect, it, vi } from 'vitest'

import { holdWorldLock, readWorldsOpenElsewhere } from '../apps/web/world-lock'

const makeLocks = () => {
  const held = new Set<string>()
  const request = (async (
    name: string,
    _options: LockOptions,
    callback: (lock: Lock | null) => unknown,
  ) => {
    if (held.has(name)) return callback(null)
    held.add(name)
    try {
      return await callback({ name, mode: 'exclusive' })
    } finally {
      held.delete(name)
    }
  }) as LockManager['request']
  return { held, locks: { request, query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }) } }
}

describe('world locks', () => {
  it('reports a held world until it is released', async () => {
    const { locks } = makeLocks()
    const release = holdWorldLock(locks, 'a')
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set(['a']))
    release()
    await vi.waitFor(async () => expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set()))
  })

  it('leaves a world with the tab that already holds it', async () => {
    const { locks } = makeLocks()
    const release = holdWorldLock(locks, 'a')
    holdWorldLock(locks, 'a')()
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set(['a']))
    release()
  })

  it('ignores locks other pages of the origin hold', async () => {
    const { held, locks } = makeLocks()
    held.add('another-site')
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set())
  })

  it('treats every world as free where the browser has no lock manager', async () => {
    holdWorldLock(undefined, 'a')()
    expect(await readWorldsOpenElsewhere(undefined)).toEqual(new Set())
  })

  it('treats every world as free when the lock query fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { locks } = makeLocks()
    expect(await readWorldsOpenElsewhere({ ...locks, query: () => Promise.reject(new Error('denied')) })).toEqual(new Set())
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
