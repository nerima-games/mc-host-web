import { Effect, Result, Schema } from 'effect'
import { createLoadingStatus, createLoadingView, loadingScreenView, loadingStatus, UiMessageTextSchema, type LoadingStageProgress, type LoadingStatus, type LoadingView } from '@nerima-games/mx-ui'
import type { MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { browserClock } from '../clock'
import { drainSettingsWrites, enqueueSettingsWrite } from './host-settings'
import { multiplayerRegistrationTokenKey } from '../multiplayer-client'
import { bootTitleMenu } from '../title-menu'
import { startTitleMusic } from './title-music'
import type { HostStorage } from '../host-storage'
import type { HostStartup } from './host-startup-errors'
import { readSessionRoute, type SessionRoute } from '../session-navigation'
import { RequestedSessionNotFoundError, RequestedSessionUnavailableError } from '../platform-adapters'

export type HostBootFailure = (reason: string, detail?: unknown) => void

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

export const bootTitle = async (
  storage: HostStorage,
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
): Promise<void> => bootTitleMenu({
  document,
  window,
  storage,
  crypto,
  requireElement,
  enqueueSettingsWrite,
  drainSettingsWrites,
  multiplayerRegistrationTokenKey,
  hot,
  startMusic: (parent, readSettings) => startTitleMusic({ document, window, parent, readSettings }),
})

export const createHostLoading = (onFailure: (detail: unknown) => void = () => {}): {
  readonly reportLoading: (progress: LoadingStageProgress) => void
  readonly failBoot: HostBootFailure
  readonly startLoading: () => void
  readonly renderLoading: (nowSecs: MonotonicTimeSecs) => void
} => {
  /**
   * Report a boot failure where BOTH a human and Playwright can see it.
   *
   * `data-mc-compose-boot` is the machine-readable half. docs/e2e-triage.md #3
   * and #7 ask "no fatal startup errors", and a page that failed to boot silently
   * looks exactly like a page that booted and drew nothing — which is precisely
   * the confusion a smoke test exists to remove.
   */
  let sessionLoading: { readonly view: LoadingView; status: LoadingStatus } | undefined
  const reportLoading = (progress: LoadingStageProgress): void => {
    if (sessionLoading === undefined) return
    const next = createLoadingStatus(progress, sessionLoading.status.startedAtSecs)
    if (Result.isFailure(next)) {
      console.error('[mc-compose] invalid loading progress', next.failure)
      return
    }
    sessionLoading.status = next.success
    sessionLoading.view.render(loadingScreenView(next.success, Effect.runSync(browserClock.monotonicSecs)))
  }

  const failBoot = (reason: string, detail?: unknown): void => {
    // UiMessageTextSchema is an unchecked string brand, so decoding a string cannot fail.
    reportLoading({ kind: 'failed', reason: Result.getOrThrow(Schema.decodeUnknownResult(UiMessageTextSchema)(reason)) })
    // A boot that never ran explains itself below; the crash screen would cover that reason.
    const running = document.body.getAttribute('data-mc-compose-boot') === 'running'
    document.body.setAttribute('data-mc-compose-boot', 'failed')
    const banner = requireElement('boot-status')
    banner.textContent = `boot failed: ${reason}`
    banner.setAttribute('data-boot-error', reason)
    console.error(`[mc-compose] boot failed: ${reason}`, detail)
    if (running) onFailure(detail)
  }

  const startLoading = (): void => {
    sessionLoading = {
      view: createLoadingView(document, requireElement('loading-root')),
      status: loadingStatus({ kind: 'preparing' }, Effect.runSync(browserClock.monotonicSecs)),
    }
  }

  const renderLoading = (nowSecs: MonotonicTimeSecs): void => {
    if (sessionLoading !== undefined) {
      if (sessionLoading.status.progress.kind === 'preparing') reportLoading({ kind: 'ready' })
      const loadingView = loadingScreenView(sessionLoading.status, nowSecs)
      sessionLoading.view.render(loadingView)
      if (loadingView === undefined) sessionLoading = undefined
    }
  }
  return { reportLoading, failBoot, startLoading, renderLoading }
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

export const startHostSessionDisplay = (
  gameShell: HTMLElement,
  sessionId: string,
  loading: ReturnType<typeof createHostLoading>,
): void => {
  gameShell.hidden = false
  document.body.setAttribute('data-mc-compose-route', 'session')
  // The minimum visible time is measured from here, when the screen appears.
  loading.startLoading()
  loading.reportLoading({ kind: 'preparing', stage: 'reading', progress: 0 })
  document.body.setAttribute('data-session-id', sessionId)
}

export const startHost = (
  startup: HostStartup,
  bootGame: (route: SessionRoute, storage: HostStorage) => Promise<void>,
  failBoot: HostBootFailure,
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
): void => {
  const route = readSessionRoute(window.location.search)
  const boot = startup.check().then(async (storage) => {
    startup.watchUncaughtErrors()
    if (route !== undefined) return bootGame(route, storage)
    await bootTitle(storage, hot)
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
