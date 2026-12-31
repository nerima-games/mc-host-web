import { Brand, Effect, Exit, Layer, Option, Result, Schema, Scope } from 'effect'
import { InputAction, KeyCode } from '@nerima-games/mc-kernel'
import { defineFormat, makeInMemoryStorage, SaveKey, saveTo, StorageError, StoragePort } from '@nerima-games/mc-save'
import { decodeWorldNameText, parseWorldSeed, type DomNode } from '@nerima-games/mx-ui'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  bootTitleMenu,
  installPlayerOnboarding,
  playerControlHints,
  type TitleMenuContext,
} from '../apps/web/title-menu'
import {
  DEFAULT_PLAYER_SETTINGS,
  loadPlayerSettings,
  PLAYER_SETTINGS_FORMAT_NAME,
  PLAYER_SETTINGS_KEY,
  type PlayerSettingsV1,
} from '../apps/web/settings'
import { listWorldRecords, openWorldRecord } from '../apps/web/world-record'
import type { HostStorage } from '../apps/web/host-storage'
import { PERSISTENCE_ANSWER_LIMIT_MS } from '../apps/web/entrypoints/host-storage-usage'
import { SessionIncompatibleError, type UnavailableSession } from '../apps/web/session-persistence'
import { SESSION_FUTURE_VERSION_MESSAGE, SESSION_STORAGE_FAILURE_MESSAGE } from '../apps/web/session-restoration'

const mocks = vi.hoisted(() => ({
  sessions: [{ sessionId: 'saved-world', metadata: { name: 'Saved World', mode: 'survival', difficulty: 'normal' }, state: { time: { ticks: 0, dayLengthTicks: 24_000 } } }],
  unavailable: [] as Array<UnavailableSession>,
  listFailure: { error: undefined as StorageError | undefined },
  listGate: { promise: undefined as Promise<void> | undefined, started: vi.fn() },
  storage: { layer: undefined as Layer.Layer<StoragePort> | undefined },
  createHostTitleScreens: vi.fn((
    _context: Parameters<typeof import('../apps/web/entrypoints/host-title-screens')['createHostTitleScreens']>[0],
  ) => ({ refresh: vi.fn(), reopen: vi.fn(), dispose: vi.fn() })),
  createSettingsView: vi.fn((
    _document: Document,
    _root: HTMLElement,
    _callbacks: Parameters<typeof import('../apps/web/settings-view')['createSettingsView']>[2],
  ) => ({
    open: vi.fn(),
    replaceSettings: vi.fn(),
    clearPersistenceError: vi.fn(),
    reportPersistenceError: vi.fn(),
    reportPersistenceSaved: vi.fn(),
    reportLoadFailure: vi.fn(),
    reportStoredRecordReplaced: vi.fn(),
    dispose: vi.fn(),
  })),
}))

vi.mock('@nerima-games/mc-save', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nerima-games/mc-save')>()
  return {
    ...actual,
    indexedDbStorageLayer: () => mocks.storage.layer ?? actual.InMemoryStorageLayer,
  }
})

vi.mock('../apps/web/entrypoints/host-title-screens', () => ({
  createHostTitleScreens: mocks.createHostTitleScreens,
}))

vi.mock('../apps/web/session-persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../apps/web/session-persistence')>()
  const { Effect } = await import('effect')
  return {
    ...actual,
    listSessionEntries: () => {
      const listing = mocks.listFailure.error === undefined
        ? Effect.succeed({ sessions: mocks.sessions, unavailable: mocks.unavailable })
        : Effect.fail(mocks.listFailure.error)
      return mocks.listGate.promise === undefined ? listing : Effect.promise(() => { mocks.listGate.started(); return mocks.listGate.promise! }).pipe(Effect.andThen(listing))
    },
  }
})

vi.mock('../apps/web/settings-view', () => ({
  createSettingsView: mocks.createSettingsView,
  applyDisplaySettings: vi.fn(),
}))

class FakeElement {
  focusCount = 0
  readonly nodeType = 1
  readonly style = { setProperty: vi.fn(), removeProperty: vi.fn() }
  hidden = false
  inert = false
  disabled = false
  value = ''
  textContent = ''
  readonly attributes = new Map<string, string>()
  readonly children: Array<FakeElement> = []
  parent: FakeElement | undefined
  readonly listeners = new Map<string, EventListenerOrEventListenerObject>()

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  querySelectorAll<T extends Element>(): NodeListOf<T> {
    return this.children as unknown as NodeListOf<T>
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.set(type, listener)
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (this.listeners.get(type) === listener) this.listeners.delete(type)
  }

  appendChild(child: DomNode): void {
    if (!(child instanceof FakeElement)) throw new Error('expected fake element')
    child.parent = this
    this.children.push(child)
  }

  remove(): void {
    if (this.parent === undefined) return
    const index = this.parent.children.indexOf(this)
    if (index >= 0) this.parent.children.splice(index, 1)
    this.parent = undefined
  }

  focus(): void { this.focusCount += 1 }

  find(attribute: string, value: string): FakeElement | undefined {
    if (this.attributes.get(attribute) === value) return this
    for (const child of this.children) {
      const found = child.find(attribute, value)
      if (found !== undefined) return found
    }
    return undefined
  }

  click(): void {
    const listener = this.listeners.get('click')
    if (typeof listener === 'function') listener.call(this, new Event('click'))
    else listener?.handleEvent(new Event('click'))
  }

  replaceChildren(...children: Array<FakeElement>): void {
    this.children.splice(0, this.children.length, ...children)
  }
}

class FakeFormElement extends FakeElement {
  valid = true

  reportValidity(): boolean {
    return this.valid
  }

  submit(): void {
    const listener = this.listeners.get('submit')
    if (typeof listener === 'function') listener.call(this, new Event('submit'))
    else listener?.handleEvent(new Event('submit'))
  }
}

class FakeSelectElement extends FakeElement {}
class FakeInputElement extends FakeElement {}
class FakeButtonElement extends FakeElement {}

const makeTitleMenuContext = () => {
  const body = new FakeElement()
  const titleScreen = new FakeElement()
  const menuParent = new FakeElement()
  const titleStatus = new FakeElement()
  const settingsRoot = new FakeElement()
  const multiplayerJoin = new FakeFormElement()
  const multiplayerWorld = new FakeSelectElement()
  const multiplayerName = new FakeInputElement()
  const multiplayerPlayer = new FakeInputElement()
  const multiplayerUrl = new FakeInputElement()
  const multiplayerRegistrationToken = new FakeInputElement()
  const multiplayerJoinButton = new FakeButtonElement()
  const elements = new Map<string, FakeElement>([
    ['title-screen', titleScreen],
    ['main-menu-root', menuParent],
    ['title-status', titleStatus],
    ['settings-root', settingsRoot],
    ['multiplayer-join', multiplayerJoin],
    ['multiplayer-world', multiplayerWorld],
    ['multiplayer-name', multiplayerName],
    ['multiplayer-player', multiplayerPlayer],
    ['multiplayer-url', multiplayerUrl],
    ['multiplayer-registration-token', multiplayerRegistrationToken],
    ['multiplayer-join-button', multiplayerJoinButton],
  ])
  const document = {
    body,
    activeElement: null,
    createElement: vi.fn(() => new FakeElement()),
  }
  const location = {
    search: '?loadError=missing-session',
    href: 'https://game.example/',
    origin: 'https://game.example',
    assign: vi.fn(),
  }
  const sessionStorage = {
    setItem: vi.fn(),
    removeItem: vi.fn(),
  }
  const window = {
    location,
    navigator: {},
    sessionStorage,
    localStorage: { length: 0, key: vi.fn(() => null), getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    HTMLFormElement: FakeFormElement,
    HTMLSelectElement: FakeSelectElement,
    HTMLInputElement: FakeInputElement,
    HTMLButtonElement: FakeButtonElement,
    HTMLElement: FakeElement,
  }
  const dispose = vi.fn()
  return {
    context: {
      document: document as unknown as Document,
      window: window as unknown as Window & typeof globalThis,
      version: '0.0.0-test',
      storage: { kind: 'indexeddb', factory: {} as IDBFactory } satisfies HostStorage,
      crypto: { randomUUID: (): ReturnType<Crypto['randomUUID']> => '12345678-abcd-1234-abcd-12345678abcd' },
      requireElement: (id: string) => {
        const element = elements.get(id)
        if (element === undefined) throw new Error(`missing fake element: ${id}`)
        return element as unknown as HTMLElement
      },
      enqueueSettingsWrite: vi.fn<TitleMenuContext['enqueueSettingsWrite']>(),
      drainSettingsWrites: vi.fn(async () => {}),
      active: () => true,
      closeScope: (scope: Effect.Success<ReturnType<typeof Scope.make>>) => Effect.runPromise(Scope.close(scope, Exit.void)),
      multiplayerRegistrationTokenKey: vi.fn(() => 'registration-key'),
      download: vi.fn(),
      navigate: location.assign,
      hot: { dispose },
      startMusic: () => async () => {},
    },
    body,
    titleScreen,
    menuParent,
    titleStatus,
    multiplayerJoin,
    multiplayerWorld,
    multiplayerName,
    multiplayerPlayer,
    multiplayerUrl,
    multiplayerRegistrationToken,
    multiplayerJoinButton,
    location,
    sessionStorage,
    dispose,
    window,
  }
}

describe('title menu boot', () => {
  afterEach(() => {
    mocks.sessions.splice(1)
    mocks.unavailable.splice(0)
    mocks.listFailure.error = undefined
    mocks.listGate.promise = undefined
    mocks.storage.layer = undefined
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('closes its scope without rendering when the title is invalidated during a read', async () => {
    const state = makeTitleMenuContext()
    let resume = (): void => {}
    mocks.listGate.promise = new Promise<void>((resolve) => { resume = resolve })
    let active = true
    const closeScope = vi.fn(state.context.closeScope)
    const boot = bootTitleMenu({ ...state.context, active: () => active, closeScope })
    await vi.waitFor(() => expect(mocks.listGate.started).toHaveBeenCalledOnce())
    active = false
    resume()
    await expect(boot).rejects.toMatchObject({ name: 'AbortError' })
    expect(closeScope).toHaveBeenCalledOnce()
    expect(state.body.attributes.get('data-mc-compose-boot')).not.toBe('running')
    expect(mocks.createHostTitleScreens).not.toHaveBeenCalled()
  })

  it('removes title listeners and closes its scope when music startup fails', async () => {
    const state = makeTitleMenuContext()
    const closeScope = vi.fn(state.context.closeScope)
    await expect(bootTitleMenu({
      ...state.context,
      closeScope,
      startMusic: () => { throw new Error('music startup failed') },
    })).rejects.toThrow('music startup failed')
    expect(state.multiplayerJoin.listeners.has('submit')).toBe(false)
    expect(state.window.removeEventListener).toHaveBeenCalledWith('focus', expect.any(Function))
    expect(state.window.removeEventListener).toHaveBeenCalledWith('pagehide', expect.any(Function))
    expect(closeScope).toHaveBeenCalledOnce()
    expect(state.titleScreen.hidden).toBe(true)
  })

  it('waits for title music to stop and removes title controls on disposal', async () => {
    const state = makeTitleMenuContext()
    let finish = (): void => {}
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const menu = await bootTitleMenu({ ...state.context, startMusic: () => () => pending })
    let done = false
    const closing = menu.dispose()
    void closing.then(() => { done = true })
    expect(menu.dispose()).toBe(closing)
    expect(state.multiplayerJoin.listeners.has('submit')).toBe(false)
    expect(state.titleScreen.hidden).toBe(true)
    expect(state.titleScreen.children).toHaveLength(0)
    await Promise.resolve()
    expect(done).toBe(false)
    finish()
    await closing
    expect(done).toBe(true)
  })

  it('does not enumerate persistent journals when using memory storage', async () => {
    const state = makeTitleMenuContext()
    const journalKeys = vi.fn(() => 0)
    Object.defineProperty(state.window.localStorage, 'length', { get: journalKeys })
    await bootTitleMenu({ ...state.context, storage: { kind: 'memory' } })
    expect(journalKeys).not.toHaveBeenCalled()
  })

  it('populates saved worlds and joins one through the title form', async () => {
    const state = makeTitleMenuContext()

    await bootTitleMenu(state.context)

    expect(state.titleScreen.hidden).toBe(false)
    expect(state.body.attributes.get('data-mc-compose-route')).toBe('title')
    expect(state.body.attributes.get('data-mc-compose-boot')).toBe('running')
    expect(state.titleStatus.textContent).toBe('The requested saved world could not be found.')
    expect(state.multiplayerWorld.children).toHaveLength(1)
    expect(state.multiplayerWorld.children[0]).toMatchObject({
      value: 'saved-world',
      textContent: 'Saved World',
    })
    expect(state.multiplayerJoinButton.disabled).toBe(false)
    expect(state.multiplayerPlayer.value).toBe('player-12345678')

    state.multiplayerWorld.value = 'saved-world'
    state.multiplayerPlayer.value = 'alice'
    state.multiplayerName.value = 'Alice'
    state.multiplayerUrl.value = 'wss://game.example/socket'
    state.multiplayerRegistrationToken.value = 'test-token'
    state.multiplayerJoin.submit()

    await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())

    expect(state.sessionStorage.setItem).toHaveBeenCalledWith('registration-key', 'test-token')
    expect(state.location.assign).toHaveBeenCalledWith(
      '/?session=saved-world&multiplayer=wss%3A%2F%2Fgame.example%2Fsocket&player=alice&multiplayerName=Alice',
    )
    expect(state.menuParent.attributes.get('aria-busy')).toBe('true')
    expect(state.dispose).toHaveBeenCalledOnce()
  })

  it('offers the player id of the last join again and keeps the one that was typed', async () => {
    const state = makeTitleMenuContext()
    state.window.localStorage.getItem.mockImplementation(((key: string) => key === 'tsumiki-lands:multiplayer-player' ? 'player-earlier' : null) as () => null)

    await bootTitleMenu(state.context)
    expect(state.multiplayerPlayer.value).toBe('player-earlier')

    state.multiplayerWorld.value = 'saved-world'
    state.multiplayerPlayer.value = 'alice'
    state.multiplayerName.value = 'Alice'
    state.multiplayerUrl.value = 'wss://game.example/socket'
    state.multiplayerJoin.submit()

    expect(state.window.localStorage.setItem).toHaveBeenCalledWith('tsumiki-lands:multiplayer-player', 'alice')
  })

  it('leaves a stored session with a blank id out of the saved worlds and reports it', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.sessions.push({ ...mocks.sessions[0]!, sessionId: '   ' })
    const state = makeTitleMenuContext()

    await bootTitleMenu(state.context)

    expect(state.multiplayerWorld.children).toHaveLength(1)
    expect(state.multiplayerWorld.children[0]).toMatchObject({
      value: 'saved-world',
      textContent: 'Saved World',
    })
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      '[mc-compose] saved session has an invalid world id',
      expect.any(Brand.BrandError),
    )
  })

  const futureVersionWorld = (): UnavailableSession => ({
    sessionId: 'future-world',
    failure: new SessionIncompatibleError({
      reason: 'future-version',
      key: SaveKey('mc-compose/session/future-world/head'),
      storedVersion: 20,
      currentVersion: 19,
    }),
  })

  it('shows the message for the failure class a game redirect names', async () => {
    const state = makeTitleMenuContext()
    state.location.search = '?loadError=future-version-session'

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe(SESSION_FUTURE_VERSION_MESSAGE)
  })

  it('says that the requested world is open in another tab', async () => {
    const state = makeTitleMenuContext()
    state.location.search = '?loadError=world-in-use'

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe('別のタブで開かれています')
  })

  it('shows nothing for a loadError value no redirect produces', async () => {
    const state = makeTitleMenuContext()
    state.location.search = '?loadError=toString'

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe('')
  })

  it('says why a stored world that cannot be opened is missing from the list', async () => {
    mocks.unavailable.push(futureVersionWorld())
    const state = makeTitleMenuContext()
    state.location.search = ''

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe(SESSION_FUTURE_VERSION_MESSAGE)
    expect(state.multiplayerWorld.children.map(({ value }) => value)).toEqual(['saved-world'])
  })

  it('keeps a redirect message over the unavailable-world message', async () => {
    mocks.unavailable.push(futureVersionWorld())
    const state = makeTitleMenuContext()
    state.location.search = '?loadError=missing-session'

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe('The requested saved world could not be found.')
  })

  it('reports a storage failure while listing worlds and still finishes the title boot', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new StorageError({ operation: 'get', key: 'mc-compose/session/saved-world/head' })
    mocks.listFailure.error = error
    const state = makeTitleMenuContext()
    state.location.search = ''

    await bootTitleMenu(state.context)

    expect(state.titleStatus.textContent).toBe(SESSION_STORAGE_FAILURE_MESSAGE)
    expect(state.multiplayerWorld.children).toEqual([])
    expect(state.multiplayerJoinButton.disabled).toBe(true)
    expect(state.body.attributes.get('data-mc-compose-boot')).toBe('running')
    expect(consoleError).toHaveBeenCalledWith('[mc-compose] saved worlds could not be listed', error)
  })

  it('shows current bindings on the first visit and hides them after dismissal', async () => {
    const state = makeTitleMenuContext()
    await bootTitleMenu(state.context)
    const root = state.titleScreen.find('data-mx-ui', 'onboarding')
    expect(root?.attributes.has('hidden')).toBe(false)
    expect(root?.find('data-onboarding-control-action', 'moveForward')).toBeDefined()
    expect(root?.find('data-onboarding-control-action', 'escape')).toBeDefined()
    const dismiss = root?.find('data-onboarding-action', 'PersistQuickControlsDismissal')
    expect(dismiss).toBeDefined()
    dismiss?.click()
    expect(state.window.localStorage.setItem).toHaveBeenCalledExactlyOnceWith('tsumiki-lands:quick-controls-dismissed', 'true')
    expect(root?.attributes.has('hidden')).toBe(true)
  })

  it('reports inaccessible browser storage instead of treating it as a first visit', async () => {
    const state = makeTitleMenuContext()
    const cause = new Error('storage denied')
    state.window.localStorage.getItem.mockImplementation(() => { throw cause })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await bootTitleMenu(state.context)
    expect(state.titleStatus.textContent).toBe('Controls preferences could not be loaded.')
    expect(error).toHaveBeenCalledExactlyOnceWith('[mc-compose] controls persistence failed', {
      _tag: 'OnboardingPersistenceFailure', operation: 'read', cause,
    })
    expect(state.titleScreen.find('data-mx-ui', 'onboarding')).toBeUndefined()
  })

  it('reopens dismissed controls from the title Controls button', async () => {
    const state = makeTitleMenuContext()
    await bootTitleMenu(state.context)
    const root = state.titleScreen.find('data-mx-ui', 'onboarding')
    root?.find('data-onboarding-action', 'PersistQuickControlsDismissal')?.click()
    expect(root?.attributes.has('hidden')).toBe(true)
    const controls = state.titleScreen.find('data-title-action', 'show-controls')
    expect(controls).toBeDefined()
    controls?.click()
    expect(root?.attributes.has('hidden')).toBe(false)
  })

  it('updates the displayed controls after rebinding a key in title settings', async () => {
    const state = makeTitleMenuContext()
    await bootTitleMenu(state.context)
    const jump = state.titleScreen.find('data-onboarding-control-action', 'jump')
    expect(jump?.children[1]?.textContent).toBe('Space')
    const callbacks = mocks.createSettingsView.mock.calls.at(-1)?.[2]
    expect(callbacks).toBeDefined()
    callbacks?.onChange({
      ...DEFAULT_PLAYER_SETTINGS,
      bindings: { ...DEFAULT_PLAYER_SETTINGS.bindings, jump: 'KeyJ' },
    })
    expect(jump?.children[1]?.textContent).toBe('J')
  })
})

describe('title menu worlds', () => {
  afterEach(() => {
    mocks.sessions.splice(1)
    mocks.storage.layer = undefined
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const bootedScreens = async (state = makeTitleMenuContext()) => {
    await bootTitleMenu(state.context)
    const context = mocks.createHostTitleScreens.mock.calls.at(-1)?.[0]
    const screens = mocks.createHostTitleScreens.mock.results.at(-1)?.value
    if (context === undefined || screens === undefined) throw new Error('the title screens were not created')
    return { state, context, screens }
  }

  const request = {
    name: Result.getOrThrow(decodeWorldNameText('New World')), mode: 'creative', difficulty: 'hard', seed: { kind: 'random' },
  } as const

  it('creates a world with every chosen option in its URL', async () => {
    const { state, context } = await bootedScreens()
    const seed = Result.getOrThrow(parseWorldSeed('-42'))

    context.createWorld({ ...request, seed, bonusChest: true })

    await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
    expect(state.location.assign).toHaveBeenCalledWith(
      './?session=new-world-12345678-abcd-1234-abcd-12345678abcd&create=1&name=New+World&mode=creative&difficulty=hard&bonusChest=true&seed=-42',
    )
  })

  describe('asks the browser to keep the saves', () => {
    const bootedWith = async (persist: () => Promise<boolean>) => {
      const state = makeTitleMenuContext()
      state.window.navigator = { storage: { persist } }
      return bootedScreens(state)
    }

    it('once, when a world is created and not at boot', async () => {
      const persist = vi.fn(async () => true)
      const { state, context } = await bootedWith(persist)
      expect(persist).not.toHaveBeenCalled()

      context.createWorld(request)
      expect(persist).toHaveBeenCalledOnce()
      context.createWorld(request)

      await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
      expect(persist).toHaveBeenCalledOnce()
    })

    it('and waits for the answer before leaving the page', async () => {
      const answer = Promise.withResolvers<boolean>()
      const { state, context } = await bootedWith(() => answer.promise)

      context.createWorld(request)
      await new Promise((resolve) => { setTimeout(resolve, 0) })
      expect(state.location.assign).not.toHaveBeenCalled()

      answer.resolve(true)
      await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
    })

    it('and creates the world when the browser refuses', async () => {
      const persist = vi.fn(async () => false)
      const { state, context } = await bootedWith(persist)

      context.createWorld(request)

      await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
      expect(persist).toHaveBeenCalledOnce()
      expect(state.titleStatus.textContent).toBe('')
    })

    it('and creates the world when the request fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const persist = vi.fn(() => Promise.reject(new TypeError('not allowed')))
      const { state, context } = await bootedWith(persist)

      context.createWorld(request)

      await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
      expect(persist).toHaveBeenCalledOnce()
    })

    it('and creates the world when the question stays unanswered', async () => {
      const { state, context } = await bootedWith(() => new Promise<boolean>(() => {}))
      vi.useFakeTimers()
      try {
        context.createWorld(request)
        await vi.advanceTimersByTimeAsync(PERSISTENCE_ANSWER_LIMIT_MS - 1)
        expect(state.location.assign).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(state.location.assign).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('but not when a saved world is opened', async () => {
      const persist = vi.fn(async () => true)
      const { state, context } = await bootedWith(persist)

      context.openWorld({ sessionId: 'saved-world' })

      await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
      expect(persist).not.toHaveBeenCalled()
    })
  })

  it('draws a random seed when none was typed', async () => {
    const { state, context } = await bootedScreens()

    context.createWorld(request)

    await vi.waitFor(() => expect(state.location.assign).toHaveBeenCalledOnce())
    expect(state.location.assign).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`&seed=${String(0x12345678)}$`, 'u')))
  })

  it('opens the screen anew when the settings cannot be saved before leaving', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { state, context, screens } = await bootedScreens()
    state.context.drainSettingsWrites.mockRejectedValueOnce(new Error('quota exceeded'))

    context.openWorld({ sessionId: 'saved-world' })

    await vi.waitFor(() => expect(screens.reopen).toHaveBeenCalledOnce())
    expect(state.location.assign).not.toHaveBeenCalled()
    expect(state.titleStatus.textContent).toBe('Could not finish saving settings. Please try again.')
  })

  it('keeps a persistent journal when removing a memory world', async () => {
    const state = makeTitleMenuContext()
    await bootTitleMenu({ ...state.context, storage: { kind: 'memory' } })
    const context = mocks.createHostTitleScreens.mock.calls.at(-1)?.[0]
    if (context === undefined) throw new Error('the title screens were not created')
    const [world] = context.worlds()
    if (world === undefined) throw new Error('the memory world was not listed')
    state.window.localStorage.removeItem.mockClear()
    await context.removeWorld(world)
    expect(state.window.localStorage.removeItem).not.toHaveBeenCalledWith('tsumiki-lands:unload-journal:saved-world')
  })

  it('removes a deleted world from the list and from storage', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    mocks.storage.layer = Layer.succeed(StoragePort, storage)
    await Effect.runPromise(Effect.provideService(openWorldRecord({
      sessionId: 'saved-world', metadata: { name: 'Saved World', mode: 'survival', difficulty: 'normal' }, savedBefore: false, now: 1,
    }), StoragePort, storage))
    const { state, context } = await bootedScreens()
    const [world] = context.worlds()
    expect(world).toMatchObject({ sessionId: 'saved-world', access: 'needs-recovery' })

    void context.removeWorld(world!)

    await vi.waitFor(() => expect(context.worlds()).toEqual([]))
    await vi.waitFor(() => expect(state.multiplayerJoinButton.disabled).toBe(true))
    expect(await Effect.runPromise(Effect.provideService(listWorldRecords(), StoragePort, storage))).toEqual(new Map())
  })

  it('reads how much the site and its worlds store', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    mocks.storage.layer = Layer.succeed(StoragePort, storage)
    const anything = Result.getOrThrow(defineFormat({ name: PLAYER_SETTINGS_FORMAT_NAME, version: 1, schema: Schema.Unknown }))
    const worldKeys = [SaveKey('mc-compose/session/saved-world/head'), SaveKey('mc-compose/session/other/checkpoint/head')]
    for (const key of [...worldKeys, SaveKey('mc-compose/elsewhere')]) {
      await Effect.runPromise(saveTo(anything, key, { key }).pipe(Effect.provideService(StoragePort, storage)))
    }
    const sealed = await Effect.runPromise(storage.readBatch(worldKeys))
    const worldBytes = sealed.reduce((sum, envelope) => sum + Option.getOrThrow(envelope).integrity.byteLength, 0)
    const state = makeTitleMenuContext()
    Object.assign(state.window.navigator, {
      storage: { estimate: async () => ({ usage: 950, quota: 1000 }), persisted: async () => false },
    })
    const { context } = await bootedScreens(state)

    expect(worldBytes).toBeGreaterThan(0)
    expect(await context.storageUsage()).toEqual({ used: 950, total: 1000, worldBytes, persistenceGranted: false })
  })

  it('tells no storage usage when the browser has none or fails to read it', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { context } = await bootedScreens()
    expect(await context.storageUsage()).toBeUndefined()
    expect(reported).not.toHaveBeenCalled()

    const state = makeTitleMenuContext()
    Object.assign(state.window.navigator, {
      storage: { estimate: async () => { throw new Error('blocked') }, persisted: async () => false },
    })
    const failing = await bootedScreens(state)
    expect(await failing.context.storageUsage()).toBeUndefined()
    expect(reported).toHaveBeenCalledOnce()
  })

  it('keeps a world another tab has open', async () => {
    const state = makeTitleMenuContext()
    const locks = {
      query: async () => ({ held: [{ name: 'tsumiki-lands:world:saved-world' }], pending: [] }),
      request: async (_name: string, _options: LockOptions, callback: (lock: null) => unknown) => callback(null),
    }
    Object.assign(state.window.navigator, { locks })
    const { context } = await bootedScreens(state)
    const [world] = context.worlds()
    expect(world?.access).toBe('locked')

    void context.removeWorld(world!)

    await vi.waitFor(() => expect(state.titleStatus.textContent).toBe('別のタブで開かれています'))
    expect(context.worlds()).toHaveLength(1)
  })

  it('saves the language chosen on the title and draws the screen again', async () => {
    const { state, context, screens } = await bootedScreens()
    context.changeLanguage('en')
    expect(state.context.enqueueSettingsWrite).toHaveBeenCalledOnce()
    expect(screens.refresh).toHaveBeenCalled()
    expect(context.worlds()[0]?.description).toBe('Survival · Normal')
  })

  it('changes the language for its caller the way the title button does', async () => {
    const state = makeTitleMenuContext()
    const menu = await bootTitleMenu(state.context)
    const context = mocks.createHostTitleScreens.mock.calls.at(-1)?.[0]
    menu.changeLanguage('en')
    expect(context?.language()).toBe('en')
    expect(state.context.enqueueSettingsWrite).toHaveBeenCalledOnce()
  })
})

describe('title menu player settings persistence', () => {
  afterEach(() => {
    mocks.storage.layer = undefined
    vi.clearAllMocks()
  })

  const settingsWithJump = (jump: string): PlayerSettingsV1 => ({
    ...DEFAULT_PLAYER_SETTINGS,
    bindings: { ...DEFAULT_PLAYER_SETTINGS.bindings, jump },
  })

  it('warns in the settings dialog when the stored settings cannot be read, and leaves the record alone', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    const unreadable = Result.getOrThrow(defineFormat({ name: PLAYER_SETTINGS_FORMAT_NAME, version: 2, schema: Schema.Unknown }))
    await Effect.runPromise(saveTo(unreadable, PLAYER_SETTINGS_KEY, { sensitivity: 99 }).pipe(
      Effect.provideService(StoragePort, storage),
    ))
    mocks.storage.layer = Layer.succeed(StoragePort, storage)
    const state = makeTitleMenuContext()

    await bootTitleMenu(state.context)

    const view = mocks.createSettingsView.mock.results.at(-1)?.value
    expect(view?.reportLoadFailure).toHaveBeenCalledOnce()
    const stored = await Effect.runPromise(Effect.flip(loadPlayerSettings()).pipe(
      Effect.provideService(StoragePort, storage),
    ))
    expect(stored._tag).toBe('SaveDecodeError')
    expect(state.context.enqueueSettingsWrite).not.toHaveBeenCalled()
  })

  it('restores the last saved settings when the latest write fails, never after an older failure', async () => {
    const state = makeTitleMenuContext()
    const settled: Array<{ readonly succeed: () => void; readonly fail: () => void }> = []
    state.context.enqueueSettingsWrite.mockImplementation((_queue, _write, onSuccess, onFailure) => {
      settled.push({ succeed: onSuccess, fail: () => onFailure(new Error('write failed')) })
    })
    await bootTitleMenu(state.context)
    const view = mocks.createSettingsView.mock.results.at(-1)?.value
    const callbacks = mocks.createSettingsView.mock.calls.at(-1)?.[2]
    const jump = state.titleScreen.find('data-onboarding-control-action', 'jump')
    const first = settingsWithJump('KeyJ')
    const second = settingsWithJump('KeyK')
    const third = settingsWithJump('KeyL')

    callbacks?.onChange(first)
    callbacks?.onChange(second)
    settled[0]?.fail()
    expect(view?.replaceSettings).not.toHaveBeenCalled()
    expect(jump?.children[1]?.textContent).toBe('K')
    settled[1]?.succeed()
    expect(view?.reportStoredRecordReplaced).toHaveBeenCalledOnce()
    expect(view?.reportPersistenceSaved).toHaveBeenCalledOnce()
    expect(state.body.attributes.get('data-player-settings-persistence')).toBe('saved')

    callbacks?.onChange(third)
    expect(jump?.children[1]?.textContent).toBe('L')
    settled[2]?.fail()
    expect(view?.replaceSettings).toHaveBeenCalledExactlyOnceWith(second)
    expect(view?.reportPersistenceError).toHaveBeenLastCalledWith('Settings could not be saved.')
    expect(view?.reportPersistenceSaved).toHaveBeenCalledOnce()
    expect(state.body.attributes.get('data-player-settings-persistence')).toBe('error')
    expect(jump?.children[1]?.textContent).toBe('K')
  })

  it('drops the load warning once any write succeeds, even when a newer write then fails', async () => {
    const state = makeTitleMenuContext()
    const settled: Array<{ readonly succeed: () => void; readonly fail: () => void }> = []
    state.context.enqueueSettingsWrite.mockImplementation((_queue, _write, onSuccess, onFailure) => {
      settled.push({ succeed: onSuccess, fail: () => onFailure(new Error('write failed')) })
    })
    await bootTitleMenu(state.context)
    const view = mocks.createSettingsView.mock.results.at(-1)?.value
    const callbacks = mocks.createSettingsView.mock.calls.at(-1)?.[2]

    callbacks?.onChange(settingsWithJump('KeyJ'))
    callbacks?.onChange(settingsWithJump('KeyK'))
    settled[0]?.succeed()
    expect(view?.reportStoredRecordReplaced).toHaveBeenCalledOnce()
    expect(view?.reportPersistenceSaved).not.toHaveBeenCalled()
    settled[1]?.fail()
    expect(view?.reportStoredRecordReplaced).toHaveBeenCalledOnce()
    expect(view?.reportPersistenceError).toHaveBeenLastCalledWith('Settings could not be saved.')
  })
})

describe('player onboarding', () => {
  it('builds quick and complete controls in a fixed action order regardless of binding insertion order', () => {
    const bindings = Object.fromEntries(Object.entries(DEFAULT_PLAYER_SETTINGS.bindings).reverse())
    const hints = playerControlHints(bindings)
    expect(hints.quickControls.map(({ action }) => action)).toEqual([
      'moveForward', 'moveBackward', 'moveLeft', 'moveRight', 'jump', 'openInventory', 'attack', 'use', 'escape',
    ])
    expect(hints.allControls.map(({ action }) => action)).toEqual([
      'moveForward', 'moveBackward', 'moveLeft', 'moveRight', 'jump', 'sneak', 'sprint',
      'openInventory', 'openChat', 'attack', 'use', 'pickBlock',
      'hotbarSlot1', 'hotbarSlot2', 'hotbarSlot3', 'hotbarSlot4', 'hotbarSlot5',
      'hotbarSlot6', 'hotbarSlot7', 'hotbarSlot8', 'hotbarSlot9', 'escape',
    ])
    expect(hints.quickControls.at(-1)).toEqual({ action: 'escape', keys: 'Escape' })
    expect(hints.allControls.at(-1)).toBe(hints.quickControls.at(-1))
  })

  it('keeps an unbound action absent without substituting a default key', () => {
    const hints = playerControlHints({ jump: 'KeyJ' })
    expect(hints.quickControls).toEqual([{ action: 'jump', keys: 'KeyJ' }, { action: 'escape', keys: 'Escape' }])
    expect(hints.allControls).toEqual(hints.quickControls)
  })

  const quickControls = [{ action: InputAction('jump'), keys: KeyCode('KeyJ') }]
  const allControls = [...quickControls, { action: InputAction('openInventory'), keys: KeyCode('KeyI') }]
  const makeOnboarding = (storage: Pick<Storage, 'getItem' | 'setItem'>) => {
    const parent = new FakeElement()
    const onFailure = vi.fn()
    const installed = installPlayerOnboarding({
      document: { createElement: () => new FakeElement() },
      parent, getStorage: () => storage,
      getQuickControls: () => quickControls, getAllControls: () => allControls, onFailure,
    })
    return { parent, onFailure, installed }
  }

  it('remembers dismissal across mounts and can explicitly reopen the controls', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.has(key) ? values.get(key)! : null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    const first = makeOnboarding(storage)
    expect(Result.isSuccess(first.installed)).toBe(true)
    first.parent.find('data-onboarding-action', 'PersistQuickControlsDismissal')?.click()
    expect(values.get('tsumiki-lands:quick-controls-dismissed')).toBe('true')
    const second = makeOnboarding(storage)
    const root = second.parent.find('data-mx-ui', 'onboarding')
    expect(root?.attributes.has('hidden')).toBe(true)
    Result.getOrThrow(second.installed).showControls()
    expect(root?.attributes.has('hidden')).toBe(false)
  })

  it('expands how-to-play to all current controls without dismissing or persisting', () => {
    const storage = { getItem: () => null, setItem: vi.fn() }
    const state = makeOnboarding(storage)
    expect(state.parent.find('data-onboarding-control-action', 'openInventory')).toBeUndefined()
    state.parent.find('data-onboarding-action', 'OpenHowToPlay')?.click()
    expect(state.parent.find('data-onboarding-control-action', 'openInventory')).toBeDefined()
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('retains the controls after a failed dismissal write and persists a retry', () => {
    const cause = new Error('quota exceeded')
    const storage = { getItem: () => null, setItem: vi.fn().mockImplementationOnce(() => { throw cause }) }
    const state = makeOnboarding(storage)
    const dismiss = state.parent.find('data-onboarding-action', 'PersistQuickControlsDismissal')
    expect(dismiss).toBeDefined()
    dismiss?.click()
    expect(state.onFailure).toHaveBeenCalledExactlyOnceWith({ _tag: 'OnboardingPersistenceFailure', operation: 'write', cause })
    expect(state.parent.find('data-mx-ui', 'onboarding')?.attributes.has('hidden')).toBe(false)
    dismiss?.click()
    expect(storage.setItem).toHaveBeenCalledTimes(2)
    expect(state.parent.find('data-mx-ui', 'onboarding')?.attributes.has('hidden')).toBe(true)
  })

  it('returns malformed stored dismissal as a typed read failure', () => {
    const state = makeOnboarding({ getItem: () => 'false', setItem: vi.fn() })
    expect(state.installed).toEqual(Result.fail({ _tag: 'OnboardingPersistenceFailure', operation: 'read', cause: 'false' }))
    expect(state.parent.children).toHaveLength(0)
  })
})
