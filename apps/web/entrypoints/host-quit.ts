import { Result, Schema } from 'effect'
import { applyUiLanguage, createQuitView, SCREEN_STRINGS, ScreenIndexSchema, UiMessageTextSchema, type UiLanguage } from '@nerima-games/mx-ui'
import { sessionSaveFailureMessage } from '../session-save-coordinator'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const index = Schema.decodeUnknownSync(ScreenIndexSchema)

/** docs/ux 80 §4.4: a save the player waits for shows its failure after this long. The save itself keeps running. */
export const SAVE_DEADLINE_MS = 10_000

export const slowSaveReason = (language: UiLanguage): string => SCREEN_STRINGS['save.reason.other'][language]

const SETTINGS_FAILURE_MESSAGE = 'Save failed. Your world is still open; please try again.'

/** 0 is the world save, 1 the player's settings. */
type SaveStep = 0 | 1

export type HostQuitState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'saving'; readonly step: SaveStep }
  | { readonly phase: 'failed'; readonly step: SaveStep; readonly reason: string; readonly save: 'pending' | 'failed' }
  | { readonly phase: 'exporting'; readonly step: SaveStep; readonly save: 'pending' | 'failed' | 'saved' }
  | { readonly phase: 'leaving' }

export type HostQuitEvent =
  /** `failure` is the reason of an automatic save that has already failed. */
  | { readonly type: 'start'; readonly failure: string | undefined }
  | { readonly type: 'sessionSaved' }
  | { readonly type: 'saved' }
  | { readonly type: 'saveFailed'; readonly step: SaveStep; readonly reason: string }
  | { readonly type: 'timedOut'; readonly reason: string }
  | { readonly type: 'retry' }
  | { readonly type: 'export' }
  | { readonly type: 'exported' }
  | { readonly type: 'exportFailed'; readonly reason: string }
  | { readonly type: 'quitWithoutSaving' }

export const transitionHostQuit = (state: HostQuitState, event: HostQuitEvent): HostQuitState => {
  switch (event.type) {
    case 'start':
      if (state.phase !== 'idle') return state
      return event.failure === undefined
        ? { phase: 'saving', step: 0 }
        : { phase: 'failed', step: 0, reason: event.failure, save: 'failed' }
    case 'sessionSaved':
      return state.phase === 'saving' || state.phase === 'failed' || state.phase === 'exporting' ? { ...state, step: 1 } : state
    case 'saved':
      if (state.phase === 'exporting') return { ...state, save: 'saved' }
      return state.phase === 'saving' || state.phase === 'failed' ? { phase: 'leaving' } : state
    case 'saveFailed':
      if (state.phase === 'exporting') return { ...state, step: event.step, save: 'failed' }
      return state.phase === 'saving' || state.phase === 'failed'
        ? { phase: 'failed', step: event.step, reason: event.reason, save: 'failed' }
        : state
    case 'timedOut':
      return state.phase === 'saving' ? { phase: 'failed', step: state.step, reason: event.reason, save: 'pending' } : state
    case 'retry':
      return state.phase === 'failed' ? { phase: 'saving', step: state.save === 'pending' ? state.step : 0 } : state
    case 'export':
      return state.phase === 'failed' ? { phase: 'exporting', step: state.step, save: state.save } : state
    case 'exported':
      return state.phase === 'exporting' ? { phase: 'leaving' } : state
    case 'exportFailed':
      if (state.phase !== 'exporting') return state
      return state.save === 'saved'
        ? { phase: 'leaving' }
        : { phase: 'failed', step: state.step, reason: event.reason, save: state.save }
    case 'quitWithoutSaving':
      return state.phase === 'failed' ? { phase: 'leaving' } : state
  }
}

export type HostQuit = {
  readonly start: () => void
  readonly progress: (chunk: number, total: number) => void
  /** The page no longer leaves, whatever the running save does. */
  readonly dispose: () => void
  /** Whether the player is waiting on the screen for the session to be saved, past the deadline too. */
  readonly saving: () => boolean
}

export const createHostQuit = (context: {
  readonly document: Document
  readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>
  readonly parent: HTMLElement
  readonly worldName: () => string
  readonly multiplayer: () => boolean
  readonly language: () => UiLanguage
  readonly lastSavedAt: () => number | undefined
  /** The error of the last automatic save while the save indicator reports it. */
  readonly saveFailure: () => { readonly error: unknown } | undefined
  readonly saveSession: () => Promise<void>
  /** `again` is true when the player asked to save once more after a failure. */
  readonly saveSettings: (again: boolean) => Promise<void>
  /** Fails with the message to show the player. */
  readonly exportWorld: () => Promise<Result.Result<void, string>>
  readonly leave: (withoutSaving: boolean) => void
  readonly schedule: (callback: () => void, delay: number) => number
  readonly cancel: (timer: number) => void
}): HostQuit => {
  const view = createQuitView(context.document, context.parent, {
    retry: () => dispatch({ type: 'retry' }),
    exportThenQuit: () => dispatch({ type: 'export' }),
    quitWithoutSaving: () => dispatch({ type: 'quitWithoutSaving' }),
    // These belong to the cleanup and done phases, which this host never renders.
    reload: () => {},
    toTitle: () => {},
  })
  let state: HostQuitState = { phase: 'idle' }
  let chunks = { done: 0, total: 0 }
  let renderedStep: SaveStep = 0
  let saveRunning = false
  let deadline: number | undefined
  let disposed = false
  // docs/ux 30 §S13: closing the page asks first from the click until the page leaves on its own.
  const confirmUnload = (event: BeforeUnloadEvent): void => { event.preventDefault() }
  const stopConfirmingUnload = (): void => { context.window.removeEventListener('beforeunload', confirmUnload) }

  const render = (): void => {
    if (state.phase === 'idle' || state.phase === 'leaving') return
    // The view ignores a step lower than one it has shown, until it is reset.
    if (state.step < renderedStep) view.render(undefined)
    renderedStep = state.step
    const multiplayer = context.multiplayer()
    const language = context.language()
    const lastSavedAt = context.lastSavedAt()
    context.parent.hidden = false
    view.render({
      mode: multiplayer ? 'multiplayer' : 'single',
      phase: state.phase === 'failed' ? 'failed' : 'running',
      // Multiplayer has one row for everything that is saved.
      step: multiplayer ? 0 : state.step,
      worldName: text(context.worldName()),
      reason: text(state.phase === 'failed' ? state.reason : ''),
      lastSave: text(lastSavedAt === undefined
        ? '—'
        : new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(lastSavedAt)),
      chunksDone: index(chunks.done),
      chunksTotal: index(chunks.total),
    })
    Result.getOrThrow(applyUiLanguage(context.parent, language))
  }
  const clearDeadline = (): void => {
    if (deadline !== undefined) context.cancel(deadline)
    deadline = undefined
  }
  const save = async (again: boolean): Promise<void> => {
    // A save that outlived its deadline is still the one to wait for.
    if (saveRunning) return
    saveRunning = true
    chunks = { done: 0, total: 0 }
    const [session, settings] = await Promise.allSettled([
      context.saveSession().then(() => dispatch({ type: 'sessionSaved' })),
      context.saveSettings(again),
    ])
    saveRunning = false
    if (session.status === 'fulfilled' && settings.status === 'fulfilled') {
      dispatch({ type: 'saved' })
      return
    }
    console.error('[mc-compose] save and quit failed', [session, settings].flatMap((result) => result.status === 'rejected' ? [result.reason] : []))
    dispatch({
      type: 'saveFailed',
      step: session.status === 'rejected' ? 0 : 1,
      reason: [
        ...(session.status === 'rejected' ? [sessionSaveFailureMessage(session.reason)] : []),
        ...(settings.status === 'rejected' ? [SETTINGS_FAILURE_MESSAGE] : []),
      ].join(' '),
    })
  }
  const exportThenLeave = async (): Promise<void> => {
    const exported = await context.exportWorld()
    dispatch(Result.isFailure(exported) ? { type: 'exportFailed', reason: exported.failure } : { type: 'exported' })
  }
  const dispatch = (event: HostQuitEvent): void => {
    if (disposed) return
    const previous = state
    state = transitionHostQuit(previous, event)
    if (state === previous) return
    if (state.phase !== previous.phase) {
      clearDeadline()
      if (state.phase === 'saving') {
        deadline = context.schedule(() => dispatch({ type: 'timedOut', reason: slowSaveReason(context.language()) }), SAVE_DEADLINE_MS)
        void save(event.type === 'retry')
      }
      if (state.phase === 'exporting') void exportThenLeave()
      if (state.phase === 'leaving') {
        stopConfirmingUnload()
        context.leave(event.type === 'quitWithoutSaving')
      } else {
        context.window.addEventListener('beforeunload', confirmUnload)
      }
    }
    render()
  }
  return {
    start: () => {
      const failure = context.saveFailure()
      dispatch({ type: 'start', failure: failure === undefined ? undefined : sessionSaveFailureMessage(failure.error) })
    },
    progress: (done, total) => {
      chunks = { done, total }
      if (state.phase === 'saving') render()
    },
    dispose: () => {
      disposed = true
      clearDeadline()
      stopConfirmingUnload()
    },
    saving: () => state.phase !== 'idle' && state.phase !== 'leaving' && state.step === 0,
  }
}
