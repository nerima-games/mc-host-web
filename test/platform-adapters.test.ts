import { afterEach, describe, expect, it, vi } from 'vitest'

import { makePlatformAdapters, RequestedSessionUnavailableError } from '../apps/web/platform-adapters'

const mocks = vi.hoisted(() => ({ openSession: vi.fn() }))

vi.mock('@nerima-games/mc-save', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nerima-games/mc-save')>()
  return { ...actual, indexedDbStorageLayer: () => actual.InMemoryStorageLayer }
})

vi.mock('../apps/web/settings', async () => {
  const { Effect } = await import('effect')
  return { loadPlayerSettingsForSession: () => Effect.succeed({ settings: {}, failure: undefined }) }
})

vi.mock('../apps/web/entrypoints/host-audio-runtime', () => ({
  makeHostAudioRuntime: () => ({ audioBackend: {}, audio: {} }),
}))

vi.mock('../apps/web/session-persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../apps/web/session-persistence')>()
  return { ...actual, openSession: mocks.openSession }
})

afterEach(() => { vi.unstubAllGlobals() })

describe('opening the routed session', () => {
  it.each([
    ['?session=world&multiplayer=ws%3A%2F%2Flocalhost%3A8787&player=p1&multiplayerName=Steve', true],
    ['?session=world', false],
  ])('tells the session store whether %s joins a server', async (search, multiplayer) => {
    const { Effect } = await import('effect')
    const { StorageError } = await import('@nerima-games/mc-save')
    mocks.openSession.mockReturnValue(Effect.fail(new StorageError({ operation: 'get', cause: 'stop here' })))
    vi.stubGlobal('indexedDB', {})
    vi.stubGlobal('window', { location: { search } })

    await expect(makePlatformAdapters({
      storage: { kind: 'indexeddb', factory: {} as IDBFactory },
      route: { kind: 'load', sessionId: 'world' },
      canvas: { setAttribute: () => {} } as unknown as HTMLCanvasElement,
      touchControls: [],
      allowsPointerLock: () => false,
      uiModalOpen: () => false,
      pointer: {} as unknown as Parameters<typeof makePlatformAdapters>[0]['pointer'],
    })).rejects.toBeInstanceOf(RequestedSessionUnavailableError)

    expect(mocks.openSession).toHaveBeenLastCalledWith('world', { multiplayer })
  })
})
