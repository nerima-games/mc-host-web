import { isQuotaExceeded, StorageError } from '@nerima-games/mc-save'
import { IDLE_SAVE_STATUS, ScreenNumberSchema, UiMessageTextSchema, UiQaMillisecondsSchema, saveStatus, type SaveStatus, type UiLanguage, type UiQaMilliseconds } from '@nerima-games/mx-ui'
import { Effect, Schema } from 'effect'
import { browserClock } from '../clock'
import { createHostSaveRetry } from './host-save-retry'
import { formatRetryIn, initialHostSaveState, transitionHostSave, type HostSaveEvent } from './host-save-state'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const number = Schema.decodeUnknownSync(ScreenNumberSchema)
const milliseconds = Schema.decodeUnknownSync(UiQaMillisecondsSchema)

export const createHostSaveIndicator = (context: {
  readonly render: (status: SaveStatus, language: UiLanguage, now: UiQaMilliseconds) => void
  readonly language: () => UiLanguage
  readonly retry: () => void
  readonly schedule: (callback: () => void, delay: number) => number
  readonly cancel: (timer: number) => void
  readonly shouldRender: (() => boolean) | undefined
}): {
  readonly render: (nowSecs: number) => void
  readonly automatic: (flush: () => void) => void
  readonly dispose: () => void
  readonly lastSavedAt: () => number | undefined
  readonly progress: (chunk: number, total: number) => void
  readonly request: (requestSave: () => Promise<void>, suspended: boolean) => Promise<void>
} => {
  let state = initialHostSaveState
  let status: SaveStatus = IDLE_SAVE_STATUS
  let inFlight: Promise<void> | undefined
  const now = (): number => Effect.runSync(browserClock.monotonicSecs)
  const gate = createHostSaveRetry({ schedule: context.schedule, cancel: context.cancel, retry: context.retry, now })
  const transition = (event: HostSaveEvent): void => { state = transitionHostSave(state, event) }
  const render = (nowSecs: number): void => {
    if (context.shouldRender?.() === false) return
    if (state.phase === 'failed') {
      const retryIn = text(formatRetryIn((state.nextRetryAt ?? nowSecs) - nowSecs))
      if (status.state !== 'failed' || status.reason !== state.reason || status.retryIn !== retryIn) {
        status = saveStatus({ state: 'failed', reason: state.reason, retryIn }, milliseconds(nowSecs * 1000))
      }
    } else if (state.phase === 'retrying') {
      if (status.state !== 'retrying' || status.chunk !== state.chunk || status.total !== state.total) {
        status = saveStatus({ state: 'retrying', chunk: number(state.chunk), total: number(state.total) }, milliseconds(nowSecs * 1000))
      }
    }
    context.render(status, context.language(), milliseconds(nowSecs * 1000))
  }
  return {
    render,
    automatic: gate.automatic,
    dispose: gate.dispose,
    lastSavedAt: () => state.lastSavedAt,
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
          const time = new Intl.DateTimeFormat(context.language(), { hour: 'numeric', minute: '2-digit' }).format(at)
          status = saveStatus({ state: 'recovered', time: text(time) }, milliseconds(now() * 1000))
        }
      }, (error: unknown) => {
        transition({ type: 'failure', now: now(), reason: error instanceof StorageError && isQuotaExceeded(error) ? 'quota' : 'other' })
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
