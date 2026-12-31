import { Array as Arr, Effect, Layer, Option, Result, Scope } from 'effect'
import { InputAction, KeyCode, WorldId } from '@nerima-games/mc-kernel'
import { IndexedDbDatabaseName } from '@nerima-games/mc-save'
import {
  createOnboardingView,
  onboardingViewModel,
  SCREEN_STRINGS,
  type CreateWorldRequest,
  type DomElement,
  type DomElementFactory,
  type QuickControlHint,
  type UiLanguage,
  type WorldListItem,
} from '@nerima-games/mx-ui'

import { hostStorageLayer, type HostStorage } from './host-storage'
import { validateMultiplayerUrl } from './multiplayer-url'
import {
  PLAYER_BINDING_ACTIONS,
  initialPlayerSettingsWrites,
  loadPlayerSettingsForSession,
  playerSettingsWriteFailed,
  playerSettingsWriteSucceeded,
  queuePlayerSettingsWrite,
  savePlayerSettings,
  type PlayerSettingsV1,
} from './settings'
import { applyDisplaySettings, createSettingsView } from './settings-view'
import { listSessionEntries, type SessionHead } from './session-persistence'
import { sessionLoadErrorMessage, sessionOpenFailureMessage } from './session-restoration'
import { namespacedKey } from './storage-namespace'
import { createSessionHref, createUniqueSessionId, sessionHref } from './session-navigation'
import { worldExportFailureMessage } from './world-export'
import { readWorldsOpenElsewhere, withClosedWorld, WORLD_IN_USE_LOAD_ERROR, worldLocksOf } from './world-lock'
import { worldListItems } from './world-record'
import { multiplayerPlayerId, MULTIPLAYER_PLAYER_KEY, remember } from './entrypoints/host-join'
import { adoptAvailableJournals } from './entrypoints/host-journal-adoption'
import { checkMultiplayerServer } from './entrypoints/host-net-overlay'
import { createHostRecipePack } from './entrypoints/host-recipe-pack'
import { createHostSavedWorlds } from './entrypoints/host-saved-worlds'
import { readStorageUsage, requestPersistentStorage } from './entrypoints/host-storage-usage'
import { createHostTitleScreens } from './entrypoints/host-title-screens'
import {
  DATABASE_NAME,
  MISSING_SESSION_ERROR,
  makeSettingsWriteQueue,
  type SettingsWriteQueue,
} from './platform-adapters'

const QUICK_CONTROLS_DISMISSED_KEY = namespacedKey('quick-controls-dismissed')
const WORLD_REMOVAL_FAILURE = { en: 'The world could not be deleted.', ja: 'ワールドを削除できませんでした。' } as const
const QUICK_CONTROL_ACTIONS = new Set(['moveForward', 'moveBackward', 'moveLeft', 'moveRight', 'jump', 'openInventory', 'attack', 'use', 'escape'])

export const playerControlHints = (bindings: PlayerSettingsV1['bindings']): {
  readonly quickControls: ReadonlyArray<QuickControlHint>
  readonly allControls: ReadonlyArray<QuickControlHint>
} => {
  // The action list is fixed; bound input codes have already passed settings validation.
  const allControls = PLAYER_BINDING_ACTIONS.flatMap((action): Array<QuickControlHint> => {
    const keys = bindings[action]
    return keys === undefined ? [] : [{ action: InputAction(action), keys: KeyCode(keys) }]
  }).concat({ action: InputAction('escape'), keys: KeyCode('Escape') })
  return { quickControls: allControls.filter(({ action }) => QUICK_CONTROL_ACTIONS.has(action)), allControls }
}

export type OnboardingPersistenceFailure = {
  readonly _tag: 'OnboardingPersistenceFailure'
  readonly operation: 'read' | 'write'
  readonly cause: unknown
}

export const onboardingFailureMessage = (failure: OnboardingPersistenceFailure): string =>
  failure.operation === 'read'
    ? 'Controls preferences could not be loaded.'
    : 'Controls could not be saved. Please try again.'

export const installPlayerOnboarding = (context: {
  readonly document: DomElementFactory
  readonly parent: DomElement
  readonly getStorage: () => Pick<Storage, 'getItem' | 'setItem'>
  readonly getQuickControls: () => ReadonlyArray<QuickControlHint>
  readonly getAllControls: () => ReadonlyArray<QuickControlHint>
  readonly onFailure: (failure: OnboardingPersistenceFailure) => void
  readonly startHidden?: boolean
}): Result.Result<{ readonly showControls: () => void; readonly render: () => void }, OnboardingPersistenceFailure> => {
  const loaded = Result.try({
    try: () => {
      const storage = context.getStorage()
      return { storage, stored: storage.getItem(QUICK_CONTROLS_DISMISSED_KEY) }
    },
    catch: (cause): OnboardingPersistenceFailure => ({ _tag: 'OnboardingPersistenceFailure', operation: 'read', cause }),
  })
  if (Result.isFailure(loaded)) return Result.fail(loaded.failure)
  const { storage, stored } = loaded.success
  if (stored !== null && stored !== 'true') {
    return Result.fail({ _tag: 'OnboardingPersistenceFailure', operation: 'read', cause: stored })
  }
  let dismissed = context.startHidden === true || stored === 'true'
  let expanded = false
  const render = (): void => view.render(onboardingViewModel({
    firstRun: true,
    quickControlsDismissed: dismissed,
    quickControls: expanded ? context.getAllControls() : context.getQuickControls(),
  }))
  const view = createOnboardingView(context.document, context.parent, {
    onIntent: (intent) => {
      if (intent._tag === 'OpenHowToPlay') {
        expanded = true
        render()
        return
      }
      const saved = Result.try({
        try: () => storage.setItem(QUICK_CONTROLS_DISMISSED_KEY, 'true'),
        catch: (cause): OnboardingPersistenceFailure => ({ _tag: 'OnboardingPersistenceFailure', operation: 'write', cause }),
      })
      if (Result.isFailure(saved)) {
        context.onFailure(saved.failure)
        return
      }
      dismissed = true
      render()
    },
  })
  render()
  return Result.succeed({ showControls: () => { dismissed = false; render() }, render })
}

export type TitleMenuContext = {
  readonly document: Document
  readonly window: Window & typeof globalThis
  readonly version: string
  readonly storage: HostStorage
  readonly active: () => boolean
  readonly closeScope: (scope: Effect.Success<ReturnType<typeof Scope.make>>) => Promise<void>
  readonly crypto: Pick<Crypto, 'randomUUID'>
  readonly requireElement: (id: string) => HTMLElement
  readonly enqueueSettingsWrite: (
    queue: SettingsWriteQueue,
    write: () => Promise<void>,
    onSuccess: () => void,
    onFailure: (error: unknown) => void,
  ) => void
  readonly drainSettingsWrites: (queue: SettingsWriteQueue) => Promise<void>
  readonly multiplayerRegistrationTokenKey: (
    url: string,
    worldId: string,
    player: string,
  ) => string
  readonly download: (blob: Blob, filename: string) => void
  readonly navigate: (href: string) => void
  readonly hot: { readonly dispose: (handler: () => void) => void } | undefined
  readonly startMusic: (
    parent: HTMLElement,
    readSettings: () => PlayerSettingsV1,
  ) => () => Promise<void>
}

export type TitleMenu = { readonly changeLanguage: (language: UiLanguage) => void; readonly dispose: () => Promise<void> }

export const bootTitleMenu = async (context: TitleMenuContext): Promise<TitleMenu> => {
  const {
    document,
    window,
    version,
    storage,
    crypto,
    requireElement,
    enqueueSettingsWrite,
    drainSettingsWrites,
    multiplayerRegistrationTokenKey,
    download,
    hot,
    startMusic,
  } = context
  const titleScreen = requireElement('title-screen')
  const menuParent = requireElement('main-menu-root')
  const titleStatus = requireElement('title-status')
  const settingsRoot = requireElement('settings-root')
  const multiplayerJoin = requireElement('multiplayer-join')
  const multiplayerWorld = requireElement('multiplayer-world')
  const multiplayerName = requireElement('multiplayer-name')
  const multiplayerPlayer = requireElement('multiplayer-player')
  const multiplayerUrl = requireElement('multiplayer-url')
  const multiplayerRegistrationToken = requireElement('multiplayer-registration-token')
  const multiplayerJoinButton = requireElement('multiplayer-join-button')
  if (!(multiplayerJoin instanceof window.HTMLFormElement)
    || !(multiplayerWorld instanceof window.HTMLSelectElement)
    || !(multiplayerName instanceof window.HTMLInputElement)
    || !(multiplayerPlayer instanceof window.HTMLInputElement)
    || !(multiplayerUrl instanceof window.HTMLInputElement)
    || !(multiplayerRegistrationToken instanceof window.HTMLInputElement)
    || !(multiplayerJoinButton instanceof window.HTMLButtonElement)) {
    throw new Error('index.html has invalid multiplayer join controls')
  }
  titleScreen.hidden = false
  multiplayerJoin.hidden = new URLSearchParams(window.location.search).get('multiplayer-dev') !== '1' && !(import.meta as ImportMeta & { readonly env: { readonly DEV: boolean } }).env.DEV
  document.body.setAttribute('data-mc-compose-route', 'title')
  const loadError = new URLSearchParams(window.location.search).get('loadError')
  if (loadError === 'missing-session') {
    titleStatus.textContent = MISSING_SESSION_ERROR
  } else {
    const message = sessionLoadErrorMessage(loadError)
    if (Option.isSome(message)) titleStatus.textContent = message.value
  }

  // DATABASE_NAME is a non-empty literal, the only IndexedDbDatabaseName requirement.
  const databaseName = IndexedDbDatabaseName(DATABASE_NAME)
  const scope = Effect.runSync(Scope.make())
  let opened = false
  const failedBootCleanup: Array<() => void | Promise<void>> = []
  try {
  const requireActive = (): void => {
    if (!context.active()) throw new DOMException('The title is no longer active', 'AbortError')
  }
  const storageContext = await Effect.runPromise(
    Effect.provideService(
      Layer.build(hostStorageLayer(storage, databaseName)),
      Scope.Scope,
      scope,
    ),
  )
  requireActive()
  const locks = worldLocksOf(window.navigator)
  if (storage.kind !== 'memory') await adoptAvailableJournals(() => window.localStorage, storageContext, locks)
  requireActive()
  // A world that cannot be opened is not listed. One message says why, unless a
  // redirect message is already shown. A failed listing shows no worlds and its
  // own message, and the title screen still boots.
  const listing = await Effect.runPromise(
    Effect.provide(listSessionEntries().pipe(Effect.result), storageContext),
  )
  requireActive()
  const listed = Result.match(listing, {
    onFailure: (error): ReadonlyArray<SessionHead> => {
      titleStatus.textContent = sessionOpenFailureMessage(error)
      console.error('[mc-compose] saved worlds could not be listed', error)
      return []
    },
    onSuccess: ({ sessions: openable, unavailable }) => {
      const firstUnavailable = Arr.head(unavailable)
      if (Option.isSome(firstUnavailable) && titleStatus.textContent === '') {
        titleStatus.textContent = sessionOpenFailureMessage(firstUnavailable.value.failure)
      }
      return openable
    },
  })
  const playerSettingsLoad = await Effect.runPromise(
    Effect.provide(loadPlayerSettingsForSession(), storageContext),
  )
  requireActive()
  let playerSettingsWrites = initialPlayerSettingsWrites(playerSettingsLoad.settings)
  if (loadError === WORLD_IN_USE_LOAD_ERROR) {
    titleStatus.textContent = SCREEN_STRINGS['worlds.inUse'][playerSettingsWrites.applied.language]
  }
  const settingsWrites = makeSettingsWriteQueue()
  let settingsView: ReturnType<typeof createSettingsView>
  const persistPlayerSettings = (next: PlayerSettingsV1): void => {
    playerSettingsWrites = queuePlayerSettingsWrite(playerSettingsWrites, next)
    document.body.setAttribute('data-player-settings-persistence', 'dirty')
    settingsView.clearPersistenceError()
    enqueueSettingsWrite(
      settingsWrites,
      () => Effect.runPromise(Effect.provide(savePlayerSettings(next), storageContext)),
      () => {
        const settled = playerSettingsWriteSucceeded(playerSettingsWrites, next)
        playerSettingsWrites = settled.writes
        settingsView.reportStoredRecordReplaced()
        if (settled.latest) {
          document.body.setAttribute('data-player-settings-persistence', 'saved')
          settingsView.reportPersistenceSaved()
        }
      },
      (error) => {
        const settled = playerSettingsWriteFailed(playerSettingsWrites, next)
        playerSettingsWrites = settled.writes
        if (settled.latest) {
          applyDisplaySettings(document, settled.writes.applied)
          settingsView.replaceSettings(settled.writes.applied)
          if (Result.isSuccess(onboarding)) onboarding.success.render()
          screens.refresh()
        }
        document.body.setAttribute('data-player-settings-persistence', 'error')
        const message = 'Settings could not be saved.'
        titleStatus.textContent = message
        settingsView.reportPersistenceError(message)
        console.error('[mc-compose] player settings persistence failed', error)
      },
    )
  }
  // Stored heads only guarantee a non-empty session id, while WorldId also rejects
  // blank ids. Such a session cannot be opened through sessionHref either, so it is
  // left out of the list and reported rather than shown under a substituted id.
  const [openable, invalidSessionIds] = Arr.partition(listed, (session) =>
    Result.map(WorldId.result(session.sessionId), () => session))
  for (const failure of invalidSessionIds) {
    console.error('[mc-compose] saved session has an invalid world id', failure)
  }
  let sessions: ReadonlyArray<SessionHead> = openable
  const savedWorlds = createHostSavedWorlds(storageContext, storage.kind === 'memory' ? undefined : () => window.localStorage)
  const records = await savedWorlds.records()
  requireActive()
  let openElsewhere = await readWorldsOpenElsewhere(locks)
  requireActive()
  const listJoinableWorlds = (): void => {
    multiplayerWorld.replaceChildren(...sessions.map(({ sessionId, metadata }) => {
      const option = document.createElement('option')
      option.value = sessionId
      option.textContent = metadata.name
      return option
    }))
    multiplayerJoinButton.disabled = sessions.length === 0
  }
  listJoinableWorlds()
  multiplayerPlayer.value = multiplayerPlayerId(() => window.localStorage, crypto)
  const onboardingParent = document.createElement('div')
  titleScreen.appendChild(onboardingParent)
  failedBootCleanup.push(() => onboardingParent.remove())
  const reportOnboardingFailure = (failure: OnboardingPersistenceFailure): void => {
    titleStatus.textContent = onboardingFailureMessage(failure)
    console.error('[mc-compose] controls persistence failed', failure)
  }
  const onboarding = installPlayerOnboarding({
    document,
    parent: onboardingParent,
    getStorage: () => window.localStorage,
    getQuickControls: () => playerControlHints(playerSettingsWrites.applied.bindings).quickControls,
    getAllControls: () => playerControlHints(playerSettingsWrites.applied.bindings).allControls,
    onFailure: reportOnboardingFailure,
  })
  let controlsButton: HTMLButtonElement | undefined
  if (Result.isFailure(onboarding)) {
    reportOnboardingFailure(onboarding.failure)
  } else {
    controlsButton = document.createElement('button')
    controlsButton.setAttribute('type', 'button')
    controlsButton.setAttribute('data-title-action', 'show-controls')
    controlsButton.addEventListener('click', () => onboarding.success.showControls())
    titleScreen.appendChild(controlsButton)
    failedBootCleanup.push(() => controlsButton?.remove())
  }
  const changePlayerSettings = (next: PlayerSettingsV1): void => {
    applyDisplaySettings(document, next)
    persistPlayerSettings(next)
    if (Result.isSuccess(onboarding)) onboarding.success.render()
    screens.refresh()
  }
  const recipePack = createHostRecipePack(document, storageContext)
  settingsView = createSettingsView(document, settingsRoot, {
    mountSection: recipePack.mount,
    onChange: (next) => changePlayerSettings(next),
    onClose: () => {
      titleScreen.inert = false
    },
  })
  failedBootCleanup.push(() => settingsView.dispose())
  if (playerSettingsLoad.failure !== undefined) {
    settingsView.reportLoadFailure()
    console.error('[mc-compose] player settings could not be read', playerSettingsLoad.failure)
  }

  let titleNavigationPending = false
  const setTitleNavigationPending = (pending: boolean): void => {
    titleNavigationPending = pending
    if (pending) menuParent.setAttribute('aria-busy', 'true')
    else menuParent.removeAttribute('aria-busy')
    for (const control of menuParent.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
      control.disabled = pending
    }
  }

  const navigateAfterSettingsSaved = async (href: string, prepare: () => Promise<void> = async () => {}): Promise<void> => {
    if (titleNavigationPending) return
    setTitleNavigationPending(true)
    try {
      await prepare()
      await drainSettingsWrites(settingsWrites)
      await recipePack.settled()
      context.navigate(href)
    } catch (error: unknown) {
      setTitleNavigationPending(false)
      screens.reopen()
      titleStatus.textContent = 'Could not finish saving settings. Please try again.'
      console.error('[mc-compose] navigation blocked by settings persistence failure', error)
    }
  }
  const openSession = async (sessionId: string): Promise<void> => {
    await navigateAfterSettingsSaved(sessionHref(sessionId))
  }
  const submitJoin = (event: Event): void => {
    event.preventDefault()
    if (titleNavigationPending || !multiplayerJoin.reportValidity()) return
    const player = multiplayerPlayer.value.trim()
    const name = multiplayerName.value.trim()
    if (player.length === 0 || name.length === 0) {
      titleStatus.textContent = 'Player name and ID cannot be blank.'
      return
    }
    const validation = validateMultiplayerUrl(multiplayerUrl.value, window.location.href)
    if (!validation.ok) {
      titleStatus.textContent = validation.message
      return
    }
    const href = new URL(sessionHref(multiplayerWorld.value), window.location.href)
    href.searchParams.set('multiplayer', validation.url.href)
    href.searchParams.set('player', player)
    href.searchParams.set('multiplayerName', name)
    const registrationToken = multiplayerRegistrationToken.value
    try {
      const registrationTokenKey = multiplayerRegistrationTokenKey(
        validation.url.href,
        multiplayerWorld.value,
        player,
      )
      if (registrationToken.length > 0) {
        window.sessionStorage.setItem(
          registrationTokenKey,
          registrationToken,
        )
      } else {
        window.sessionStorage.removeItem(registrationTokenKey)
      }
    } catch (error: unknown) {
      titleStatus.textContent = 'Legacy registration token could not be stored for navigation.'
      console.error('[mc-compose] multiplayer registration token storage failed', error)
      return
    }
    remember(() => window.localStorage, MULTIPLAYER_PLAYER_KEY, player)
    void navigateAfterSettingsSaved(`${href.pathname}${href.search}`)
  }
  multiplayerJoin.addEventListener('submit', submitJoin)
  failedBootCleanup.push(() => multiplayerJoin.removeEventListener('submit', submitJoin))
  const createWorld = async ({ name, mode, difficulty, seed, bonusChest }: CreateWorldRequest): Promise<void> => {
    titleStatus.textContent = ''
    const sessionId = createUniqueSessionId(name, sessions.map((session) => session.sessionId), () => crypto.randomUUID())
    await navigateAfterSettingsSaved(createSessionHref(
      sessionId,
      { name, mode, difficulty },
      bonusChest === true,
      // The first eight digits of a version 4 UUID are random.
      seed.kind === 'fixed' ? seed.value : Number.parseInt(crypto.randomUUID().slice(0, 8), 16),
    ), () => requestPersistentStorage(window.navigator.storage))
  }
  const language = (): UiLanguage => playerSettingsWrites.applied.language
  const removeWorld = async (world: WorldListItem): Promise<void> => {
    titleStatus.textContent = ''
    const { sessionId } = world
    try {
      const removed = await withClosedWorld(locks, sessionId, () => savedWorlds.remove(sessionId))
      if (removed) sessions = sessions.filter((session) => session.sessionId !== sessionId)
      else titleStatus.textContent = SCREEN_STRINGS['worlds.inUse'][language()]
    } catch (error: unknown) {
      titleStatus.textContent = WORLD_REMOVAL_FAILURE[language()]
      console.error('[mc-compose] the world could not be removed', error)
    }
    listJoinableWorlds()
    await refreshOpenElsewhere()
  }
  const exportWorld = async (sessionId: string): Promise<void> => {
    titleStatus.textContent = ''
    try {
      const exported = await savedWorlds.exportFile(sessionId)
      if (Option.isNone(exported)) {
        titleStatus.textContent = MISSING_SESSION_ERROR
        return
      }
      const { bytes, fileName } = exported.value
      download(new Blob([bytes.slice()], { type: 'application/zip' }), fileName)
      titleStatus.textContent = SCREEN_STRINGS['toast.exported'][language()].replace('{file}', () => fileName)
    } catch (error: unknown) {
      titleStatus.textContent = worldExportFailureMessage(error, language())
      console.error('[mc-compose] world export failed', error)
    }
  }
  const refreshOpenElsewhere = async (): Promise<void> => {
    openElsewhere = await readWorldsOpenElsewhere(locks)
    screens.refresh()
  }

  const changeLanguage = (next: UiLanguage): void =>
    changePlayerSettings({ ...playerSettingsWrites.applied, language: next })
  const screens = createHostTitleScreens({
    document,
    parent: menuParent,
    version,
    language,
    worlds: () => worldListItems({ sessions, records, openElsewhere, now: Date.now(), language: language() }),
    createWorld: (request) => { void createWorld(request) },
    openWorld: ({ sessionId }) => { void openSession(sessionId) },
    removeWorld,
    storageUsage: () => readStorageUsage(window.navigator.storage, savedWorlds.bytes),
    exportWorld: ({ sessionId }) => { void exportWorld(sessionId) },
    openSettings: () => {
      const returnFocus = document.activeElement instanceof window.HTMLElement
        ? document.activeElement
        : menuParent
      titleStatus.textContent = ''
      titleScreen.inert = true
      settingsView.open(playerSettingsWrites.applied, returnFocus)
    },
    showHelp: () => {
      if (Result.isFailure(onboarding)) return reportOnboardingFailure(onboarding.failure)
      onboarding.success.showControls()
      onboardingParent.scrollIntoView({ block: 'start' })
    },
    changeLanguage,
    localize: () => applyDisplaySettings(document, playerSettingsWrites.applied),
    pageUrl: () => window.location.href,
    getStorage: () => window.localStorage,
    crypto,
    checkServer: checkMultiplayerServer,
    navigate: (href) => { void navigateAfterSettingsSaved(href) },
  })
  failedBootCleanup.push(() => screens.dispose())
  const handleWindowFocus = (): void => { void refreshOpenElsewhere() }
  window.addEventListener('focus', handleWindowFocus)
  failedBootCleanup.push(() => window.removeEventListener('focus', handleWindowFocus))
  applyDisplaySettings(document, playerSettingsWrites.applied)
  const handleTitlePageHide = (event: PageTransitionEvent): void => {
    if (!event.persisted) void dispose()
  }
  window.addEventListener('pagehide', handleTitlePageHide)
  failedBootCleanup.push(() => window.removeEventListener('pagehide', handleTitlePageHide))
  const stopMusic = startMusic(titleScreen, () => playerSettingsWrites.applied)
  failedBootCleanup.push(stopMusic)
  let closing: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    if (closing !== undefined) return closing
    window.removeEventListener('pagehide', handleTitlePageHide)
    window.removeEventListener('focus', handleWindowFocus)
    multiplayerJoin.removeEventListener('submit', submitJoin)
    screens.dispose()
    settingsView.dispose()
    controlsButton?.remove()
    onboardingParent.remove()
    titleScreen.hidden = true
    titleScreen.inert = false
    closing = Promise.all([stopMusic(), context.closeScope(scope)]).then(() => {})
    return closing
  }
  hot?.dispose(() => { void dispose() })
  document.body.setAttribute('data-mc-compose-boot', 'running')
  opened = true
  return { changeLanguage, dispose }
  } finally {
    if (!opened) {
      for (const cleanup of failedBootCleanup.reverse()) {
        try { await cleanup() } catch (error: unknown) { console.error('[mc-compose] title cleanup failed', error) }
      }
      titleScreen.hidden = true
      titleScreen.inert = false
      await context.closeScope(scope)
    }
  }
}
