import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect, Scope } from 'effect'

import { isSoftwareRenderer, makePlatformAdapters, RequestedSessionUnavailableError } from '../apps/web/platform-adapters'
import { dimensionChunk, sessionState } from './fixtures/session-state'

describe('software renderer detection', () => {
  it.each([
    ['Google SwiftShader', true],
    ['Microsoft Basic Render Driver', true],
    ['llvmpipe', true],
    ['softpipe', true],
    ['Software Rasterizer', true],
    ['NVIDIA GeForce', false],
  ])('classifies %s', (renderer, expected) => {
    const context = {
      RENDERER: 1,
      getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 2 }),
      getParameter: (parameter: number) => parameter === 2 ? renderer : 'hardware',
    } as unknown as WebGLRenderingContext
    expect(isSoftwareRenderer(context)).toBe(expected)
  })

  it('uses RENDERER when the debug extension is unavailable', () => {
    const context = {
      RENDERER: 1,
      getExtension: () => null,
      getParameter: () => 'Microsoft Basic Render Driver',
    } as unknown as WebGLRenderingContext
    expect(isSoftwareRenderer(context)).toBe(true)
    expect(isSoftwareRenderer(null)).toBe(false)
  })
})

const mocks = vi.hoisted(() => ({ openSession: vi.fn(), withLegacyEnchantedItems: vi.fn() }))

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

vi.mock('../apps/web/legacy-enchanted-items', () => ({ withLegacyEnchantedItems: mocks.withLegacyEnchantedItems }))

afterEach(() => { vi.unstubAllGlobals() })

const openWorld = (storage: Parameters<typeof makePlatformAdapters>[0]['storage'] = { kind: 'indexeddb', factory: {} as IDBFactory }, search = '') => {
  const scope = Effect.runSync(Scope.make())
  return makePlatformAdapters({
  search,
  updateUrl: () => {},
  beginCaptureClick: () => undefined,
  scope,
  addFinalizer: (finalizer) => Effect.runSync(Scope.addFinalizer(scope, finalizer)),
  addAsyncFinalizer: (finalizer) => Effect.runPromise(Scope.addFinalizer(scope, finalizer)),
  storage,
  worldLockHeld: () => true,
  adoptionStorage: (storage) => storage,
  route: { kind: 'load', sessionId: 'world' },
  canvas: { setAttribute: () => {} } as unknown as HTMLCanvasElement,
  touchControls: [],
  allowsPointerLock: () => false,
  uiModalOpen: () => false,
  pointer: {} as unknown as Parameters<typeof makePlatformAdapters>[0]['pointer'],
  })
}

describe('opening the routed session', () => {
  it('saves twenty chunks without scheduling yields on timers', async () => {
    const { Effect } = await import('effect')
    const { saveSession } = await import('../apps/web/session-persistence')
    const observeTimers = () => ({
      timeout: vi.spyOn(globalThis, 'setTimeout'),
      immediate: vi.spyOn(globalThis, 'setImmediate'),
    })
    const timers: { current?: ReturnType<typeof observeTimers> } = {}
    let completed = false
    mocks.openSession.mockImplementation(() => {
      timers.current = observeTimers()
      return saveSession({
        sessionId: 'world',
        revision: 'r1',
        metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
        state: sessionState(1),
        chunks: Array.from({ length: 20 }, (_, cx) => dimensionChunk('overworld', cx, 0, 1)),
        yieldBudgetMillis: () => 0,
      }).pipe(Effect.flatMap(() => Effect.sync(() => { completed = true })), Effect.flatMap(() => Effect.die('stop after save')))
    })
    vi.stubGlobal('indexedDB', {})
    vi.stubGlobal('window', { location: { search: '?session=world' }, localStorage: { getItem: () => null } })

    try {
      await expect(openWorld()).rejects.toBeDefined()
      expect(completed).toBe(true)
      expect(timers.current).toBeDefined()
      expect(timers.current?.timeout).not.toHaveBeenCalled()
      expect(timers.current?.immediate).not.toHaveBeenCalled()
    } finally {
      timers.current?.timeout.mockRestore()
      timers.current?.immediate.mockRestore()
    }
  })

  it.each([
    ['?session=world&multiplayer=ws%3A%2F%2Flocalhost%3A8787&player=p1&multiplayerName=Steve', true],
    ['?session=world', false],
  ])('tells the session store whether %s joins a server', async (search, multiplayer) => {
    const { Effect } = await import('effect')
    const { StorageError } = await import('@nerima-games/mc-save')
    mocks.openSession.mockReturnValue(Effect.fail(new StorageError({ operation: 'get', cause: 'stop here' })))
    vi.stubGlobal('indexedDB', {})
    vi.stubGlobal('window', { location: { search }, localStorage: { getItem: () => null } })

    await expect(openWorld(undefined, search)).rejects.toBeInstanceOf(RequestedSessionUnavailableError)

    expect(mocks.openSession).toHaveBeenLastCalledWith('world', { multiplayer })
  })

  it('does not read the persistent journal when opening in memory', async () => {
    const { Effect } = await import('effect')
    const { StorageError } = await import('@nerima-games/mc-save')
    const getItem = vi.fn(() => null)
    mocks.openSession.mockClear()
    mocks.openSession.mockReturnValue(Effect.fail(new StorageError({ operation: 'get', cause: 'stop here' })))
    vi.stubGlobal('window', { location: { search: '?session=world' }, localStorage: { getItem } })

    await expect(openWorld({ kind: 'memory' })).rejects.toBeInstanceOf(RequestedSessionUnavailableError)
    expect(mocks.openSession).toHaveBeenCalledOnce()
    expect(mocks.openSession).toHaveBeenCalledWith('world', { multiplayer: false })
    expect(getItem).not.toHaveBeenCalled()
  })

  it('moves the enchantments of an older save onto its stacks', async () => {
    const { Effect, Option } = await import('effect')
    const state = { saved: 'state' }
    const reached = new Error('stop here')
    mocks.openSession.mockReturnValue(Effect.succeed(Option.some({ _tag: 'Live', head: { state } })))
    mocks.withLegacyEnchantedItems.mockImplementation(() => { throw reached })
    vi.stubGlobal('indexedDB', {})
    vi.stubGlobal('window', { location: { search: '?session=world' }, localStorage: { getItem: () => null } })

    await expect(openWorld()).rejects.toBe(reached)

    expect(mocks.withLegacyEnchantedItems).toHaveBeenCalledWith(state)
  })
})
