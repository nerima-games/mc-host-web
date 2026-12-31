import { Effect, Exit, Schema, Scope } from 'effect'
import { createLoadingSessionView, ScreenNumberSchema, UiMessageTextSchema, type LoadingSessionView, type LoadingStageProgress } from '@nerima-games/mx-ui'
import { browserClock } from '../clock'
import { drainSettingsWrites, enqueueSettingsWrite } from './host-settings'
import { multiplayerRegistrationTokenKey, readMultiplayerQuery } from '../multiplayer-client'
import { bootTitleMenu, type TitleMenu } from '../title-menu'
import { startTitleMusic } from './title-music'
import type { HostStorage } from '../host-storage'
import { downloadBlob } from './host-render'
import type { HostStartup } from './host-startup-errors'
import { readSessionRoute, type SessionRoute } from '../session-navigation'
import type { SessionMetadata } from '../session-persistence'
import { holdWorldLock, WORLD_IN_USE_LOAD_ERROR, worldLocksOf, type HeldWorldLock } from '../world-lock'
import { RequestedSessionNotFoundError, RequestedSessionUnavailableError } from '../platform-adapters'

export type HostBootFailure = (reason: string, detail?: unknown) => void

export const retainFailedVisit = (body: Pick<HTMLElement, 'getAttribute'>, crashed: boolean): boolean =>
  crashed || body.getAttribute('data-mc-compose-boot') === 'failed'

export const requireElement = (id: string): HTMLElement => {
  const element = document.getElementById(id)
  if (element === null) {
    throw new Error(`index.html is missing #${id}`)
  }
  return element
}

/**
 * The same, narrowed to a canvas.
 *
 * `instanceof` and not a cast. `makeWorldRenderer` is generic in the canvas
 * type — mc-render cannot name `HTMLCanvasElement` — so THIS call site is where
 * the real type is supplied and where a `<div id="game-canvas">` would
 * otherwise sail through into `new WebGLRenderer` and fail somewhere inside
 * three with a message about a null context.
 */
export const requireCanvas = (id: string): HTMLCanvasElement => {
  const element = requireElement(id)
  if (!(element instanceof HTMLCanvasElement)) {
    throw new Error(`#${id} is a ${element.tagName}, not a <canvas>`)
  }
  return element
}

declare const __APP_VERSION__: string

export const bootTitle = async (
  storage: HostStorage,
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
): Promise<TitleMenu> => bootTitleMenu({
  document,
  window,
  version: __APP_VERSION__,
  storage,
  closeScope: (scope) => Effect.runPromise(Scope.close(scope, Exit.void)),
  crypto,
  requireElement,
  enqueueSettingsWrite,
  drainSettingsWrites,
  multiplayerRegistrationTokenKey,
  download: downloadBlob,
  hot,
  startMusic: (parent, readSettings) => startTitleMusic({ document, window, parent, readSettings }),
})

export type StartEvent = { readonly isTrusted: boolean }

type LoadingSession = {
  readonly metadata: SessionMetadata | undefined
  readonly multiplayer: boolean
}

type LoadingPhase =
  | { readonly phase: 'loading'; readonly stage: 0 | 1 | 2 | 3; readonly fraction: number }
  | { readonly phase: 'ready' }
  | { readonly phase: 'failed'; readonly stage: 0 | 1 | 2 | 3; readonly reason: string }

const SLOW_CHECK_MS = 1_000
const GENERATION_START = 0.25
const uiText = Schema.decodeUnknownSync(UiMessageTextSchema)
const screenNumber = Schema.decodeUnknownSync(ScreenNumberSchema)

const loadingPhaseOf = (progress: Extract<LoadingStageProgress, { readonly kind: 'preparing' }>): LoadingPhase => {
  if (progress.stage === 'reading') return { phase: 'loading', stage: 0, fraction: 0 }
  if (progress.stage === 'render-preparation') {
    const reported = typeof progress.progress === 'number' ? progress.progress : 0.75
    return { phase: 'loading', stage: 2, fraction: Math.min(1, Math.max(0, (reported - 0.75) * 4)) }
  }
  const reported = typeof progress.progress === 'number' ? progress.progress : GENERATION_START
  return { phase: 'loading', stage: 1, fraction: Math.min(1, Math.max(0, (reported - GENERATION_START) * 2)) }
}

export type HostLoading = {
  readonly reportLoading: (progress: LoadingStageProgress) => void
  readonly failBoot: HostBootFailure
  readonly startLoading: (session: LoadingSession) => void
  readonly describeWorld: (metadata: SessionMetadata) => void
  readonly onStart: (handler: (event: StartEvent) => void) => void
  /** True until the player starts the session: the world is drawn but does not run. */
  readonly startPending: () => boolean
  /** `firstView` is how much of the first view is on screen, from 0 to 1. */
  readonly renderLoading: (firstView: () => number) => void
}

export const createHostLoading = (onFailure: (detail: unknown) => void = () => {}): HostLoading => {
  /**
   * Report a boot failure where BOTH a human and Playwright can see it.
   *
   * `data-mc-compose-boot` is the machine-readable half. docs/e2e-triage.md #3
   * and #7 ask "no fatal startup errors", and a page that failed to boot silently
   * looks exactly like a page that booted and drew nothing — which is precisely
   * the confusion a smoke test exists to remove.
   */
  let loading: {
    readonly view: LoadingSessionView
    readonly root: HTMLElement
    readonly close: () => void
    session: LoadingSession
    phase: LoadingPhase
    progressedAtSecs: number
  } | undefined
  let startSession = (_event: StartEvent): void => {}

  const monotonicSecs = (): number => Effect.runSync(browserClock.monotonicSecs)
  const render = (): void => {
    if (loading === undefined) return
    const { session, phase, progressedAtSecs, view } = loading
    view.render({
      worldName: uiText(session.metadata?.name ?? ''),
      ...(session.metadata === undefined ? {} : { mode: session.metadata.mode, difficulty: session.metadata.difficulty }),
      multiplayer: session.multiplayer,
      elapsedWithoutProgressSeconds: screenNumber(Math.max(0, monotonicSecs() - progressedAtSecs)),
      ...(phase.phase === 'loading'
        ? { ...phase, fraction: screenNumber(phase.fraction) }
        : phase.phase === 'failed' ? { ...phase, reason: uiText(phase.reason) } : phase),
    })
  }
  const advance = (phase: LoadingPhase): void => {
    if (loading === undefined) return
    loading.phase = phase
    loading.progressedAtSecs = monotonicSecs()
    render()
  }
  const currentStage = (): 0 | 1 | 2 | 3 =>
    loading === undefined || loading.phase.phase === 'ready' ? 3 : loading.phase.stage

  const reportLoading = (progress: LoadingStageProgress): void => {
    if (progress.kind === 'ready') advance({ phase: 'ready' })
    else if (progress.kind === 'failed') advance({ phase: 'failed', stage: currentStage(), reason: progress.reason })
    else advance(loadingPhaseOf(progress))
  }

  const failBoot = (reason: string, detail?: unknown): void => {
    advance({ phase: 'failed', stage: currentStage(), reason })
    // A boot that never ran explains itself below; the crash screen would cover that reason.
    const running = document.body.getAttribute('data-mc-compose-boot') === 'running'
    document.body.setAttribute('data-mc-compose-boot', 'failed')
    const banner = requireElement('boot-status')
    banner.textContent = `boot failed: ${reason}`
    banner.setAttribute('data-boot-error', reason)
    console.error(`[mc-compose] boot failed: ${reason}`, detail)
    if (running) onFailure(detail)
  }

  const startLoading = (session: LoadingSession): void => {
    const root = requireElement('loading-root')
    let click: StartEvent = { isTrusted: false }
    const recordClick = (event: MouseEvent): void => { click = event }
    // The game listens for keys on the window. None of them is meant for it yet.
    const holdKey = (event: KeyboardEvent): void => {
      if (loading?.phase.phase !== 'failed') event.stopImmediatePropagation()
    }
    const slowCheck = window.setInterval(render, SLOW_CHECK_MS)
    root.addEventListener('click', recordClick, true)
    window.addEventListener('keydown', holdKey, true)
    const close = (): void => {
      window.clearInterval(slowCheck)
      root.removeEventListener('click', recordClick, true)
      window.removeEventListener('keydown', holdKey, true)
      view.render()
      view.destroy()
      root.replaceChildren()
      loading = undefined
    }
    const view = createLoadingSessionView(document, root, {
      start: () => {
        if (loading?.phase.phase !== 'ready') return
        close()
        startSession(click)
      },
      cancel: () => window.location.assign('./'),
    })
    loading = { view, root, close, session, phase: { phase: 'loading', stage: 0, fraction: 0 }, progressedAtSecs: monotonicSecs() }
    render()
  }

  const describeWorld = (metadata: SessionMetadata): void => {
    if (loading === undefined) return
    loading.session = { ...loading.session, metadata }
    render()
  }

  // Called at the start of each frame.
  const renderLoading = (firstView: () => number): void => {
    if (loading === undefined || loading.phase.phase !== 'loading') return
    if (loading.phase.stage !== 3) return advance({ phase: 'loading', stage: 3, fraction: 0 })
    const fraction = firstView()
    if (fraction < 1) {
      if (fraction > loading.phase.fraction) advance({ phase: 'loading', stage: 3, fraction })
      return
    }
    advance({ phase: 'ready' })
    loading.root.querySelector<HTMLElement>('[data-testid="btn-S04-start"]')?.focus({ preventScroll: true })
  }
  return {
    reportLoading,
    failBoot,
    startLoading,
    describeWorld,
    onStart: (handler) => { startSession = handler },
    startPending: () => loading !== undefined,
    renderLoading,
  }
}

export const initializeHostSessionControls = (fpsValue: HTMLElement): {
  readonly multiplayerStatus: HTMLOutputElement
  readonly multiplayerChat: HTMLElement
  readonly multiplayerChatLog: HTMLOListElement
} => {
  const multiplayerStatus = requireElement('multiplayer-status')
  const multiplayerChat = requireElement('multiplayer-chat')
  const multiplayerChatLog = requireElement('multiplayer-chat-log')
  if (!(multiplayerStatus instanceof HTMLOutputElement)
    || !(multiplayerChat instanceof HTMLElement)
    || !(multiplayerChatLog instanceof HTMLOListElement)) {
    throw new Error('index.html has invalid multiplayer game controls')
  }
  fpsValue.setAttribute('data-fps-source', 'mx-ui-frame-dt')
  return { multiplayerStatus, multiplayerChat, multiplayerChatLog }
}

export type GameShellFocus = Pick<HTMLElement, 'inert'> & { readonly sync: () => void }

/**
 * Shows the session behind its loading screen. The pause menu sets `inert` on
 * the result, not on the shell: the shell also takes no focus until the player
 * starts, and `sync` must run then.
 */
export const startHostSessionDisplay = (
  gameShell: Pick<HTMLElement, 'hidden' | 'inert'>,
  route: SessionRoute,
  loading: Pick<HostLoading, 'startLoading' | 'startPending'>,
): GameShellFocus => {
  gameShell.hidden = false
  document.body.setAttribute('data-mc-compose-route', 'session')
  loading.startLoading({
    metadata: route.kind === 'create' ? route.metadata : undefined,
    multiplayer: readMultiplayerQuery(window.location.search) !== undefined,
  })
  document.body.setAttribute('data-session-id', route.sessionId)
  let inert = false
  const sync = (): void => { gameShell.inert = inert || loading.startPending() }
  sync()
  return {
    sync,
    get inert() { return inert },
    set inert(next) {
      inert = next
      sync()
    },
  }
}

export const startHost = (
  startup: HostStartup,
  bootGame: (route: SessionRoute, storage: HostStorage, releaseWorld: HeldWorldLock) => Promise<void>,
  failBoot: HostBootFailure,
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
  onTitle: (title: TitleMenu) => void,
): void => {
  const route = readSessionRoute(window.location.search)
  const boot = startup.check().then(async (storage) => {
    startup.watchUncaughtErrors()
    if (route !== undefined) {
      const releaseWorld = await holdWorldLock(worldLocksOf(window.navigator), route.sessionId)
      if (releaseWorld !== undefined) return bootGame(route, storage, releaseWorld)
      window.location.replace(`./?loadError=${WORLD_IN_USE_LOAD_ERROR}`)
      return
    }
    onTitle(await bootTitle(storage, hot))
    startup.watchVersion()
  })
  void boot.catch((error: unknown) => {
    if (error instanceof RequestedSessionNotFoundError) {
      window.location.replace('./?loadError=missing-session')
      return
    }
    if (error instanceof RequestedSessionUnavailableError) {
      console.warn('[mc-compose] session unavailable', error.cause)
      window.location.replace(`./?loadError=${error.loadError}`)
      return
    }
    failBoot('boot threw', error)
  })
}

export const createHostHotDispose = (
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
): ((callback: () => void) => void) => (callback) => { hot?.dispose(callback) }

export const markHostRunning = (body: Pick<HTMLElement, 'setAttribute'>): void => {
  body.setAttribute('data-mc-compose-boot', 'running')
}
