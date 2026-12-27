import { afterEach, describe, expect, it, vi } from 'vitest'

import { startHost } from '../apps/web/entrypoints/host-boot'
import type { HostStartup } from '../apps/web/entrypoints/host-startup-errors'
import type { HostStorage } from '../apps/web/host-storage'
import { makeWorldLocks } from './helpers/world-locks'

const startup = {
  check: async () => ({ kind: 'memory' }) as unknown as HostStorage,
  watchUncaughtErrors: () => {},
  watchVersion: () => {},
} as unknown as HostStartup

/** Opens a world address in a new tab of the browser that owns `locks`. */
const openTab = (locks: ReturnType<typeof makeWorldLocks>['locks'], search = '?session=a') => {
  const replace = vi.fn()
  vi.stubGlobal('window', { location: { search, replace }, navigator: { locks } })
  const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => {})
  const fail = vi.fn()
  startHost(startup, boot, fail, undefined, () => {})
  return { boot, fail, replace }
}

describe('starting a session whose world another tab has open', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns to the title without starting the game, and enters once the other tab leaves', async () => {
    const wait = new AbortController()
    const { locks } = makeWorldLocks()
    const first = openTab(locks)
    await vi.waitFor(() => expect(first.boot).toHaveBeenCalledOnce())

    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(wait.signal)
    const second = openTab(locks)
    await vi.waitFor(() => expect(AbortSignal.timeout).toHaveBeenCalledOnce())
    wait.abort(new DOMException('waited too long', 'TimeoutError'))
    await vi.waitFor(() => expect(second.replace).toHaveBeenCalledWith('./?loadError=world-in-use'))
    expect(second.boot).not.toHaveBeenCalled()
    expect(second.fail).not.toHaveBeenCalled()

    first.boot.mock.calls[0]?.[2]()
    const third = openTab(locks)
    await vi.waitFor(() => expect(third.boot).toHaveBeenCalledOnce())
    expect(third.replace).not.toHaveBeenCalled()
  })

  it('starts another world while one is open', async () => {
    const { locks } = makeWorldLocks()
    const first = openTab(locks)
    await vi.waitFor(() => expect(first.boot).toHaveBeenCalledOnce())
    const second = openTab(locks, '?session=b')
    await vi.waitFor(() => expect(second.boot).toHaveBeenCalledOnce())
  })
})
