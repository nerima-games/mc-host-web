import { Brand, Result, Schema } from 'effect'
import { createQuitView, createStartupErrorView, SCREEN_STRINGS, ScreenIndexSchema, UiMessageTextSchema, type StartupErrorModel } from '@nerima-games/mx-ui'
import type { HostStorage } from '../host-storage'
import { ASSET_MISSING_EVENT } from '../music-assets'
import { namespacedKey, STORAGE_NAMESPACE } from '../storage-namespace'
import { SAVE_DEADLINE_MS, slowSaveReason } from './host-quit'

const PLAY_WITHOUT_SAVING_KEY = namespacedKey('play-without-saving')
const PROBE_DATABASE_NAME = `${STORAGE_NAMESPACE}-probe`
const VERSION_CHECK_INTERVAL_MS = 600_000
/** A context that three can restore comes back within a few frames; this is far past that. */
const CONTEXT_RESTORE_DEADLINE_MS = 5_000

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const noChunks = Schema.decodeUnknownSync(ScreenIndexSchema)(0)
// mx-ui exports the model but not the seed's schema; the world seed is a host constant.
const worldSeed = Brand.nominal<Extract<StartupErrorModel, { readonly kind: 'crash' }>['details']['seed']>()

export type HostSessionHooks = {
  readonly save: () => Promise<void>
  readonly stop: () => void
  readonly discardJournal: () => void
  readonly lastSavedAtMillis: () => number | undefined
  readonly worldName: () => string
  /** Fails with the message to show the player. */
  readonly exportWorld: () => Promise<Result.Result<void, string>>
  /** Pauses the game and refuses its input until the returned release is called. */
  readonly hold: (notice?: 'restoring-display') => () => void
}

export type HostStartupContext = {
  readonly document: Document
  readonly window: Window & typeof globalThis
  readonly parent: HTMLElement
  readonly version: string
  readonly worldSeed: number
}

export type HostStartup = {
  /** Resolves with the storage to use. It stays pending while the page cannot start at all. */
  readonly check: () => Promise<HostStorage>
  readonly crash: (cause: 'unexpected' | 'context-lost') => void
  readonly crashed: () => boolean
  readonly attachSession: (hooks: HostSessionHooks) => void
  readonly detachSession: () => void
  /** True when quitting would discard the world; the failed save with its export is then shown. */
  readonly refuseUnsavedQuit: () => boolean
  readonly watchUncaughtErrors: () => void
  readonly watchContextLoss: (canvas: HTMLCanvasElement) => () => void
  readonly watchVersion: () => void
}

const hasWebGl2 = (document: Document): boolean => {
  const context = document.createElement('canvas').getContext('webgl2')
  context?.getExtension('WEBGL_lose_context')?.loseContext()
  return context !== null
}

// A throwaway name: opening the game's own database without a version would
// create it empty, ahead of mc-save's upgrade.
const openProbe = (window: Window): Promise<IDBFactory | undefined> => new Promise((resolve) => {
  const opened = Result.try(() => {
    const factory = window.indexedDB
    return { factory, request: factory.open(PROBE_DATABASE_NAME) }
  })
  if (Result.isFailure(opened)) {
    console.error('[mc-compose] browser storage is unavailable', opened.failure)
    resolve(undefined)
    return
  }
  const { factory, request } = opened.success
  request.onsuccess = () => {
    request.result.close()
    factory.deleteDatabase(PROBE_DATABASE_NAME)
    resolve(factory)
  }
  request.onerror = () => {
    console.error('[mc-compose] browser storage is unavailable', request.error)
    resolve(undefined)
  }
})

export const createHostStartup = (context: HostStartupContext): HostStartup => {
  const { document, window, parent } = context
  let session: HostSessionHooks | undefined
  let crashed = false
  /** True once the player plays on the in-memory layer, which a navigation discards. */
  let ephemeral = false
  /** True while an error screen covers the page. */
  let covered = false
  let acceptPlayWithoutSaving: (() => void) | undefined
  let saveFailed = false
  /** Settles when the save the crash started has succeeded or failed. */
  let crashSave: Promise<boolean> | undefined
  let exporting = false
  let savedDuringExport = false
  let saveError: unknown

  // docs/ux 00 §11: closing the page asks first while a save these screens started has not succeeded.
  const confirmUnload = (event: BeforeUnloadEvent): void => { event.preventDefault() }
  const startConfirmingUnload = (): void => window.addEventListener('beforeunload', confirmUnload)
  const stopConfirmingUnload = (): void => window.removeEventListener('beforeunload', confirmUnload)

  const leave = (): void => {
    stopConfirmingUnload()
    // A crashed session keeps running until nothing more has to be read from it.
    if (crashed) session?.stop()
    // S13 ends on the title. A world held in memory also has nothing to reload.
    if (crashed || ephemeral) window.location.assign('./')
    else window.location.reload()
  }
  const view = createStartupErrorView(document, parent, {
    retry: () => window.location.reload(),
    playWithoutSaving: () => acceptPlayWithoutSaving?.(),
    toTitle: () => { void leaveForTitle() },
    copyDetails: (details) => {
      window.navigator.clipboard.writeText(details).catch((error: unknown) => {
        console.error('[mc-compose] the error details could not be copied', error)
      })
    },
    update: () => window.location.reload(),
    later: () => show(undefined),
    saveAndReload: () => { void saveThenReload() },
    openDirect: () => { window.open(window.location.href, '_blank', 'noopener') },
  })
  const saveFailure = createQuitView(document, parent, {
    retry: () => { void saveThenReload() },
    exportThenQuit: () => { void exportThenStay() },
    quitWithoutSaving: () => { session?.discardJournal(); leave() },
    // These belong to the cleanup and done phases, which this view never renders.
    reload: () => {},
    toTitle: () => {},
  })
  // A save into the in-memory layer succeeds and is lost with the document, so
  // it must not let the page be left.
  const notSaved = (): Error => new Error(SCREEN_STRINGS['error.storage.badge'][document.documentElement.lang === 'en' ? 'en' : 'ja'])
  const persist = async (running: HostSessionHooks): Promise<void> => {
    if (ephemeral) throw notSaved()
    await running.save()
  }
  const cover = (): void => {
    covered = true
    session?.hold()
  }
  /** Past the deadline the failure choices appear; the save keeps running, and its success still leaves. */
  const showFailureWhenSlow = async <Saved>(save: Promise<Saved>): Promise<Saved> => {
    const deadline = window.setTimeout(() => {
      showSaveFailure(new Error(slowSaveReason(document.documentElement.lang === 'en' ? 'en' : 'ja')))
    }, SAVE_DEADLINE_MS)
    try {
      return await save
    } finally {
      window.clearTimeout(deadline)
    }
  }
  const saveThenReload = async (): Promise<void> => {
    // A retry hides the choices until this save has its own result.
    if (saveFailed) renderQuit('running', '—')
    startConfirmingUnload()
    try {
      await showFailureWhenSlow(session === undefined ? Promise.resolve() : persist(session))
    } catch (error: unknown) {
      console.error('[mc-compose] the session could not be saved, so the page was not reloaded', error)
      showSaveFailure(error)
      return
    }
    stopConfirmingUnload()
    if (exporting) savedDuringExport = true
    else leave()
  }
  // The page cannot tell whether the download reached the disk, so it stays on
  // the failure after an export; the player leaves with "quit without saving".
  const exportThenStay = async (): Promise<void> => {
    if (session === undefined) return
    const crashedBefore = crashed
    exporting = true
    savedDuringExport = false
    renderQuit('running', '—')
    const exported = await session.exportWorld()
    // A crash that arrived during the export keeps its screen.
    if (crashed !== crashedBefore) return
    exporting = false
    if (savedDuringExport) leave()
    else showSaveFailure(Result.isFailure(exported) ? new Error(exported.failure) : saveError)
  }
  const renderQuit = (phase: 'running' | 'failed', reason: string): void => {
    cover()
    view.render(undefined)
    parent.hidden = false
    saveFailure.render({
      mode: 'single',
      phase,
      step: 0,
      worldName: text(session?.worldName() ?? ''),
      reason: text(reason),
      lastSave: text(lastSave()),
      chunksDone: noChunks,
      chunksTotal: noChunks,
    })
  }
  const showSaveFailure = (error: unknown): void => {
    saveError = error
    // The export decides what comes next: it leaves, or shows its own failure.
    if (exporting) return
    saveFailed = true
    renderQuit('failed', error instanceof Error ? error.message : String(error))
  }
  const refuseUnsavedQuit = (): boolean => {
    if (ephemeral) {
      startConfirmingUnload()
      showSaveFailure(notSaved())
    }
    return ephemeral
  }
  const saveAfterCrash = async (): Promise<boolean> => {
    if (session === undefined) return true
    startConfirmingUnload()
    try {
      await persist(session)
    } catch (error: unknown) {
      console.error('[mc-compose] the crashed session could not be saved', error)
      showSaveFailure(error)
      return false
    }
    stopConfirmingUnload()
    // The export still reads the session; leaving stops it.
    if (!exporting) session.stop()
    return true
  }
  const leaveForTitle = async (): Promise<void> => {
    if (crashSave !== undefined) {
      // The em dash is never shown: only the failed phase prints a reason.
      if (session !== undefined && !saveFailed) renderQuit('running', '—')
      if (!await showFailureWhenSlow(crashSave)) return
    }
    if (exporting) {
      savedDuringExport = true
      return
    }
    window.location.assign('./')
  }
  const show = (model: StartupErrorModel | undefined): void => {
    // A crash is the last screen of the document; a later notice must not replace it,
    // nor cover the choices of a failed save.
    if ((crashed || saveFailed) && model?.kind !== 'crash') return
    if (saveFailed) saveFailure.render(undefined)
    parent.hidden = model === undefined
    view.render(model)
    if (model === undefined) covered = false
    else cover()
  }

  const rememberedChoice = (): boolean => Result.getOrElse(
    Result.try(() => window.sessionStorage.getItem(PLAY_WITHOUT_SAVING_KEY) === 'true'),
    () => false,
  )
  const check = async (): Promise<HostStorage> => {
    if (window.top !== window.self) {
      show({ kind: 'framed' })
      return new Promise(() => {})
    }
    if (!hasWebGl2(document)) {
      show({ kind: 'webgl' })
      return new Promise(() => {})
    }
    // Storage that works again wins over the choice made while it did not.
    const factory = await openProbe(window)
    if (factory !== undefined) return { kind: 'indexeddb', factory }
    const playInMemory = (): HostStorage => {
      ephemeral = true
      return { kind: 'memory' }
    }
    if (rememberedChoice()) return playInMemory()
    show({ kind: 'storage' })
    return new Promise((resolve) => {
      acceptPlayWithoutSaving = () => {
        const remembered = Result.try(() => window.sessionStorage.setItem(PLAY_WITHOUT_SAVING_KEY, 'true'))
        if (Result.isFailure(remembered)) console.error('[mc-compose] the choice lasts for this page only', remembered.failure)
        show(undefined)
        resolve(playInMemory())
      }
    })
  }

  const lastSave = (): string => {
    const millis = ephemeral ? undefined : session?.lastSavedAtMillis()
    return millis === undefined ? '—' : new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(millis)
  }
  const crash = (cause: 'unexpected' | 'context-lost'): void => {
    if (crashed) return
    const running = session !== undefined
    const model: StartupErrorModel = {
      kind: 'crash',
      lastSave: text(lastSave()),
      details: {
        version: text(context.version),
        seed: worldSeed(context.worldSeed),
        session: running ? 'ingame' : document.body.getAttribute('data-mc-compose-route') === 'session' ? 'loading' : 'title',
        stage: cause === 'context-lost' ? 'render' : 'session',
        error: cause === 'context-lost' ? 'context-lost' : running ? 'stage-failed' : 'unexpected',
      },
    }
    show(model)
    crashed = true
    exporting = false
    crashSave = saveAfterCrash()
  }

  const watchUncaughtErrors = (): void => {
    window.addEventListener('error', (event) => {
      // Events without an error object are browser notices (ResizeObserver and the like).
      if (event.error === null || event.error === undefined) return
      crash('unexpected')
    })
    window.addEventListener('unhandledrejection', () => crash('unexpected'))
  }
  const updated = (event: Event): void => {
    event.preventDefault()
    show({ kind: 'updated' })
  }
  // Only a deployed build publishes the file.
  const otherVersionPublished = async (): Promise<boolean> => {
    try {
      const response = await window.fetch('./version.json', { cache: 'no-store' })
      if (!response.ok) return false
      const published: unknown = await response.json()
      return typeof published === 'object' && published !== null && 'version' in published && published.version !== context.version
    } catch (error: unknown) {
      // Offline, or a preview server answering with its HTML page.
      console.warn('[mc-compose] the published version could not be read', error)
      return false
    }
  }
  // A file the running version loads late is gone: a newer deploy replaced it.
  window.addEventListener('vite:preloadError', updated)
  // A single missing sound is only silence, unless another version has been published.
  window.addEventListener(ASSET_MISSING_EVENT, () => {
    void otherVersionPublished().then((replaced) => { if (replaced) show({ kind: 'updated' }) })
  })

  const watchContextLoss = (canvas: HTMLCanvasElement): (() => void) => {
    let deadline: number | undefined
    let release: (() => void) | undefined
    const lost = (): void => {
      release = session?.hold('restoring-display')
      deadline = window.setTimeout(() => crash('context-lost'), CONTEXT_RESTORE_DEADLINE_MS)
    }
    const restored = (): void => {
      window.clearTimeout(deadline)
      release?.()
      release = undefined
    }
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    return () => {
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
      window.clearTimeout(deadline)
      release?.()
      release = undefined
    }
  }

  const watchVersion = (): void => {
    let timer: number | undefined
    const checkVersion = async (): Promise<void> => {
      if (!await otherVersionPublished()) return
      window.clearInterval(timer)
      show({ kind: 'outdated' })
    }
    timer = window.setInterval(() => { void checkVersion() }, VERSION_CHECK_INTERVAL_MS)
    void checkVersion()
  }

  const attachSession = (hooks: HostSessionHooks): void => {
    session = hooks
    // The page can crash while a session is still loading, before there is anything to stop.
    if (covered) hooks.hold()
    if (crashed) hooks.stop()
  }

  return { check, crash, crashed: () => crashed, attachSession, detachSession: () => { session = undefined }, refuseUnsavedQuit, watchUncaughtErrors, watchContextLoss, watchVersion }
}
