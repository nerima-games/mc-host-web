import { isQuotaExceeded, StorageError } from '@nerima-games/mc-save'
import { IDLE_SAVE_STATUS, ScreenNumberSchema, UiMessageTextSchema, UiQaMillisecondsSchema, saveStatus, type SaveStatus, type UiLanguage, type UiQaMilliseconds } from '@nerima-games/mx-ui'
import { Effect, Schema } from 'effect'
import { browserClock } from '../clock'
import { createHostSaveRetry } from './host-save-retry'
import { formatLastSaved, formatRetryIn, initialHostSaveState, transitionHostSave, type HostSaveEvent, type HostSaveFailureReason } from './host-save-state'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const number = Schema.decodeUnknownSync(ScreenNumberSchema)
const milliseconds = Schema.decodeUnknownSync(UiQaMillisecondsSchema)

const PERMISSION_ERROR_NAMES: ReadonlySet<string> = new Set(['SecurityError', 'NotAllowedError'])

const failureReason = (error: unknown): HostSaveFailureReason => {
  if (!(error instanceof StorageError)) return 'other'
  if (isQuotaExceeded(error)) return 'quota'
  return error.cause instanceof DOMException && PERMISSION_ERROR_NAMES.has(error.cause.name) ? 'permission' : 'other'
}

export const createHostSaveIndicator = (context: {
  readonly render: (status: SaveStatus, language: UiLanguage, now: UiQaMilliseconds) => void
  readonly language: () => UiLanguage
  readonly retry: () => void
  readonly schedule: (callback: () => void, delay: number) => number
  readonly cancel: (timer: number) => void
  readonly shouldRender: (() => boolean) | undefined
}): {
  readonly render: (nowSecs: number) => void
  /** Redraws the notice on screen in another language, for a capture whose frame loop is stopped. */
  readonly relabel: (language: UiLanguage) => void
  readonly automatic: (flush: () => void) => void
  readonly dispose: () => void
  readonly lastSavedAt: () => number | undefined
  /** The error of the last save, until another save starts. */
  readonly failure: () => { readonly error: unknown } | undefined
  readonly progress: (chunk: number, total: number) => void
  readonly request: (requestSave: () => Promise<void>, suspended: boolean) => Promise<void>
} => {
  let state = initialHostSaveState
  let status: SaveStatus = IDLE_SAVE_STATUS
  let inFlight: Promise<void> | undefined
  let renderedAt: UiQaMilliseconds | undefined
  let recoveredAt: number | undefined
  const present = (language: UiLanguage, at: UiQaMilliseconds): void => {
    renderedAt = at
    context.render(status, language, at)
  }
  let lastFailure: { readonly error: unknown } | undefined
  const now = (): number => Effect.runSync(browserClock.monotonicSecs)
  const gate = createHostSaveRetry({ schedule: context.schedule, cancel: context.cancel, retry: context.retry, now })
  const transition = (event: HostSaveEvent): void => { state = transitionHostSave(state, event) }
  // Nothing has been saved since boot until the first success, so there is no last save to name.
  const failedStatus = (
    failed: Readonly<Pick<Extract<SaveStatus, { state: 'failed' }>, 'state' | 'reason' | 'retryIn'>>,
    language: UiLanguage,
    at: UiQaMilliseconds,
  ): SaveStatus => {
    const saved = state.lastSavedAt === undefined
      ? undefined
      : formatLastSaved(language, state.lastSavedAt, Effect.runSync(browserClock.wallClockEpochMillis))
    return saveStatus(saved === undefined ? failed : { ...failed, time: text(saved.time), relative: text(saved.relative) }, at)
  }
  const recoveredStatus = (savedAt: number, language: UiLanguage, at: UiQaMilliseconds): SaveStatus =>
    saveStatus({ state: 'recovered', time: text(new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(savedAt)) }, at)
  const relabel = (language: UiLanguage): void => {
    if (renderedAt === undefined) return
    if (status.state === 'failed') status = failedStatus({ state: 'failed', reason: status.reason, retryIn: status.retryIn }, language, renderedAt)
    if (status.state === 'recovered' && recoveredAt !== undefined) status = recoveredStatus(recoveredAt, language, renderedAt)
    present(language, renderedAt)
  }
  const render = (nowSecs: number): void => {
    if (context.shouldRender?.() === false) return
    if (state.phase === 'failed') {
      const retryIn = text(formatRetryIn((state.nextRetryAt ?? nowSecs) - nowSecs))
      if (status.state !== 'failed' || status.reason !== state.reason || status.retryIn !== retryIn) {
        const failed = { state: 'failed', reason: state.reason, retryIn } as const
        status = failedStatus(failed, context.language(), milliseconds(nowSecs * 1000))
      }
    } else if (state.phase === 'retrying') {
      if (status.state !== 'retrying' || status.chunk !== state.chunk || status.total !== state.total) {
        status = saveStatus({ state: 'retrying', chunk: number(state.chunk), total: number(state.total) }, milliseconds(nowSecs * 1000))
      }
    }
    present(context.language(), milliseconds(nowSecs * 1000))
  }
  return {
    render,
    relabel,
    automatic: gate.automatic,
    dispose: gate.dispose,
    lastSavedAt: () => state.lastSavedAt,
    failure: () => state.phase === 'failed' ? lastFailure : undefined,
    progress: (chunk: number, total: number): void => { transition({ type: 'progress', chunk, total }) },
    request: (requestSave: () => Promise<void>, suspended: boolean): Promise<void> => {
      if (suspended) return Promise.reject(new Error('saving is suspended: the saved world was made from another seed'))
      if (inFlight !== undefined) return inFlight
      gate.started()
      transition({ type: 'start' })
      inFlight = requestSave().then(() => {
        const wasFailed = state.failures > 0
        const at = Effect.runSync(browserClock.wallClockEpochMillis)
        transition({ type: 'success', at })
        gate.succeeded()
        if (wasFailed) {
          recoveredAt = at
          status = recoveredStatus(at, context.language(), milliseconds(now() * 1000))
        }
      }, (error: unknown) => {
        lastFailure = { error }
        transition({ type: 'failure', now: now(), reason: failureReason(error) })
        if (state.nextRetryAt !== undefined) gate.failed(state.nextRetryAt)
        throw error
      }).finally(() => { inFlight = undefined })
      return inFlight
    },
  }
}

export const reportHostPersistenceFailure = (error: unknown): void => {
  document.body.setAttribute('data-session-persistence', 'failed')
  console.error('[mc-compose] session persistence failed', error)
}
