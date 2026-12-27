import { afterEach, describe, expect, it, vi } from 'vitest'

import { holdWorldLock, readWorldsOpenElsewhere } from '../apps/web/world-lock'
import { makeWorldLocks } from './helpers/world-locks'

/** Replaces the wait for another tab, so a test ends it when it chooses. */
const controlWait = () => {
  const wait = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(wait.signal)
  return { end: () => wait.abort(new DOMException('waited too long', 'TimeoutError')) }
}

describe('world locks', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('reports a held world until it is released', async () => {
    const { locks } = makeWorldLocks()
    const release = await holdWorldLock(locks, 'a')
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set(['a']))
    release?.()
    await vi.waitFor(async () => expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set()))
  })

  it('refuses a world another tab keeps open', async () => {
    const wait = controlWait()
    const { locks } = makeWorldLocks()
    await holdWorldLock(locks, 'a')
    const second = holdWorldLock(locks, 'a')
    wait.end()
    expect(await second).toBeUndefined()
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set(['a']))
  })

  it('takes over a world whose previous page is still closing', async () => {
    const { locks } = makeWorldLocks()
    const release = await holdWorldLock(locks, 'a')
    const reloaded = holdWorldLock(locks, 'a')
    release?.()
    expect(await reloaded).toBeTypeOf('function')
  })

  it('ignores locks other pages of the origin hold', async () => {
    const { held, locks } = makeWorldLocks()
    held.add('another-site')
    expect(await readWorldsOpenElsewhere(locks)).toEqual(new Set())
  })

  it('treats every world as free where the browser has no lock manager', async () => {
    expect(await holdWorldLock(undefined, 'a')).toBeTypeOf('function')
    expect(await readWorldsOpenElsewhere(undefined)).toEqual(new Set())
  })

  it('opens the world when the browser refuses to lock at all', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { locks } = makeWorldLocks()
    const request = (() => Promise.reject(new DOMException('denied', 'SecurityError'))) as LockManager['request']
    expect(await holdWorldLock({ ...locks, request }, 'a')).toBeTypeOf('function')
    expect(warn).toHaveBeenCalledOnce()
  })

  it('treats every world as free when the lock query fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { locks } = makeWorldLocks()
    expect(await readWorldsOpenElsewhere({ ...locks, query: () => Promise.reject(new Error('denied')) })).toEqual(new Set())
    expect(warn).toHaveBeenCalledOnce()
  })
})
