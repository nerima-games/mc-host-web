import { bootTitle, requireCanvas, requireElement, type HostBootFailure, type HostGameSession, type HostLoading } from './entrypoints/host-boot'
import type { HostStartup } from './entrypoints/host-startup-errors'
import type { HostStorage } from './host-storage'
import type { TitleMenu } from './title-menu'
import { readSessionRoute, type SessionRoute } from './session-navigation'
import { holdWorldLock, WORLD_IN_USE_LOAD_ERROR, worldLocksOf, type HeldWorldLock } from './world-lock'
import { RequestedSessionNotFoundError, RequestedSessionUnavailableError } from './platform-adapters'

export const SAVE_QUIESCENCE_DEADLINE_MS = 5_000

export const waitForSaveQuiescence = async (
  quiesce: () => Promise<void>,
  schedule: (callback: () => void, delay: number) => number,
  cancel: (timer: number) => void,
): Promise<boolean> => {
  let timer: number | undefined
  const deadline = new Promise<false>((resolve) => {
    timer = schedule(() => resolve(false), SAVE_QUIESCENCE_DEADLINE_MS)
  })
  try {
    return await Promise.race([quiesce().then(() => true, () => false), deadline])
  } catch {
    return false
  } finally {
    if (timer !== undefined) cancel(timer)
  }
}

export const closeSession = async (context: {
  readonly quiesce: () => Promise<void>
  readonly close: () => Promise<void>
  readonly navigate: () => void
  readonly schedule: (callback: () => void, delay: number) => number
  readonly cancel: (timer: number) => void
}): Promise<'closed' | 'navigating'> => {
  if (!await waitForSaveQuiescence(async () => { await context.quiesce(); await context.close() }, context.schedule, context.cancel)) {
    context.navigate()
    return 'navigating'
  }
  return 'closed'
}

export const startHost = (
  startup: HostStartup,
  bootGame: (route: SessionRoute, storage: HostStorage, releaseWorld: HeldWorldLock, search: string, signal: AbortSignal, leave: () => void, updateUrl: (href: string) => void, cleanupStarted: () => void) => Promise<HostGameSession | undefined>,
  loading: Pick<HostLoading, 'onCancel' | 'suspend' | 'dispose'>,
  failBoot: HostBootFailure,
  hot: { readonly dispose: (handler: () => void) => void } | undefined,
  onTitle: (title: TitleMenu) => void,
): void => {
  void startup.check().then(async (storage) => {
    startup.watchUncaughtErrors()
    let title: TitleMenu | undefined
    let active: HostGameSession | undefined
    let booting: Promise<void> | undefined
    let controller: AbortController | undefined
    let phase: 'title' | 'title-loading' | 'loading' | 'playing' | 'closing' | 'failed' = 'title'
    let sessionUrl = ''
    let destination: string | undefined
    let watchingVersion = false
    let invalidated = false
    let reloadTitle = false
    let visitStarted = false
    let deadline: { readonly promise: Promise<false>; readonly timer: number } | undefined
    const isClosing = (): boolean => phase === 'closing'
    const beginDeadline = (): Promise<false> => {
      if (deadline !== undefined) return deadline.promise
      let timer = 0
      const promise = new Promise<false>((resolve) => { timer = window.setTimeout(() => resolve(false), SAVE_QUIESCENCE_DEADLINE_MS) })
      deadline = { promise, timer }
      return promise
    }
    const clearDeadline = (): void => {
      if (deadline !== undefined) window.clearTimeout(deadline.timer)
      deadline = undefined
    }
    const failDeadline = (): void => {
      if (invalidated) return
      invalidated = true
      window.location.assign('./')
    }

    const showTitle = async (): Promise<void> => {
      phase = 'title-loading'
      let next: TitleMenu
      try {
        next = await bootTitle(storage, hot, (href) => { void enter(href, true) }, () => !invalidated)
      } catch (error: unknown) {
        if (invalidated) return
        throw error
      }
      if (invalidated) { await next.dispose(); return }
      title = next
      onTitle(title)
      phase = 'title'
      if (!watchingVersion) { startup.watchVersion(); watchingVersion = true }
      const target = destination
      destination = undefined
      if (target !== undefined && readSessionRoute(new URL(target, window.location.href).search) !== undefined) {
        void enter(target, false)
      }
    }
    const returnToTitle = async (push: boolean): Promise<void> => {
      if (phase === 'closing' || invalidated) return
      phase = 'closing'
      loading.suspend()
      requireElement('game-shell').inert = true
      let hadActive = false
      const closing = Promise.race([(async () => {
        await Promise.resolve()
        await booting
        if (active !== undefined) {
          hadActive = true
          const session = active
          await session.quiesce()
          await session.close()
          active = undefined
        }
      })().then(() => true, () => false), beginDeadline()])
      controller?.abort()
      const completed = await closing
      clearDeadline()
      if (invalidated) return
      if (!completed) {
        failDeadline()
        return
      }
      if (!hadActive) {
        requireElement('game-shell').hidden = true
        const canvas = requireCanvas('game-canvas')
        canvas.replaceWith(canvas.cloneNode(false))
      }
      loading.dispose()
      const target = destination === undefined ? undefined : new URL(destination, window.location.href)
      destination = undefined
      if (push) window.history.pushState(null, '', target === undefined ? './' : `${target.pathname}${target.search}${target.hash}`)
      if (target !== undefined && readSessionRoute(target.search) !== undefined) {
        phase = 'title'
        await enter(target.href, false)
      } else {
        await showTitle()
      }
    }
    const enter = async (href: string, push: boolean): Promise<void> => {
      if (invalidated || (phase !== 'title' && phase !== 'failed')) return
      const url = new URL(href, window.location.href)
      const route = readSessionRoute(url.search)
      if (route === undefined) return
      phase = 'loading'
      visitStarted = false
      document.body.setAttribute('data-mc-compose-boot', 'loading')
      const current = new AbortController()
      controller = current
      booting = (async () => {
        await title?.dispose()
        title = undefined
        if (current.signal.aborted) return
        if (push) window.history.pushState(null, '', `${url.pathname}${url.search}`)
        sessionUrl = `${url.pathname}${url.search}`
        const releaseWorld = await holdWorldLock(worldLocksOf(window.navigator), route.sessionId)
        if (current.signal.aborted || invalidated) { await releaseWorld?.(); return }
        if (releaseWorld === undefined) {
          window.history.replaceState(null, '', `./?loadError=${WORLD_IN_USE_LOAD_ERROR}`)
          await showTitle()
          return
        }
        let release: Promise<void> | undefined
        const releaseOnce = Object.assign(() => {
          release ??= releaseWorld()
          return release
        }, { held: () => release === undefined && releaseWorld.held() })
        try {
          visitStarted = true
          active = await bootGame(route, storage, releaseOnce, url.search, current.signal, () => { void returnToTitle(true) }, (href) => {
            if (invalidated || current.signal.aborted) return
            const currentUrl = new URL(href, window.location.href)
            sessionUrl = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
            window.history.replaceState(null, '', sessionUrl)
          }, () => {
            if (phase === 'closing' || invalidated) return
            void beginDeadline().then(() => { if (phase !== 'closing') failDeadline() })
          })
          if (active === undefined) {
            if (release === undefined) throw new Error('the visit did not release the world lock')
            await release
            if (!isClosing()) clearDeadline()
          }
          if (!current.signal.aborted && !invalidated) {
            sessionUrl = `${window.location.pathname}${window.location.search}`
            phase = active === undefined ? 'failed' : 'playing'
          }
        } catch (error: unknown) {
          try {
            if (release === undefined) throw new Error('the visit did not release the world lock', { cause: error })
            await release
            if (!isClosing()) clearDeadline()
          } catch (releaseError: unknown) {
            if (current.signal.aborted) throw releaseError
            if (!invalidated) { invalidated = true; window.location.assign('./') }
            return
          }
          if (current.signal.aborted || invalidated) return
          if (error instanceof RequestedSessionNotFoundError || error instanceof RequestedSessionUnavailableError) {
            const reason = error instanceof RequestedSessionNotFoundError ? 'missing-session' : error.loadError
            window.history.replaceState(null, '', `./?loadError=${reason}`)
            loading.dispose()
            requireElement('game-shell').hidden = true
            const canvas = requireCanvas('game-canvas')
            canvas.replaceWith(canvas.cloneNode(false))
            await showTitle()
            return
          }
          failBoot('boot threw', error)
          phase = 'failed'
        }
      })()
      const thisBoot = booting
      try { await thisBoot } catch (error: unknown) {
        if (!current.signal.aborted && !invalidated) throw error
      } finally {
        if (!isClosing()) clearDeadline()
        if (booting === thisBoot) booting = undefined
        if (controller === current) controller = undefined
      }
    }
    loading.onCancel(() => { void returnToTitle(true) })
    window.addEventListener('pagehide', (event) => {
      reloadTitle = event.persisted && (phase === 'title' || phase === 'title-loading' || phase === 'failed' || ((phase === 'loading' || phase === 'closing') && !visitStarted))
      invalidated = true
      const interrupted = controller
      queueMicrotask(() => interrupted?.abort())
    })
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted || !reloadTitle) return
      reloadTitle = false
      window.location.reload()
    })
    window.addEventListener('popstate', () => {
      if (invalidated) return
      if (phase === 'title-loading') { destination = window.location.href; return }
      if (phase === 'closing') {
        window.history.pushState(null, '', sessionUrl)
        return
      }
      if (active !== undefined) {
        const first = destination === undefined
        destination ??= window.location.href
        window.history.pushState(null, '', sessionUrl)
        if (first && active.quit() === false) destination = undefined
      } else if (booting !== undefined) {
        destination = window.location.href
        void returnToTitle(false)
      } else {
        const route = readSessionRoute(window.location.search)
        if (route === undefined && title === undefined) void returnToTitle(false)
        else void enter(window.location.href, false)
      }
    })
    if (readSessionRoute(window.location.search) === undefined) await showTitle()
    else await enter(window.location.href, false)
  }).catch((error: unknown) => failBoot('boot threw', error))
}
