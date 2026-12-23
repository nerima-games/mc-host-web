export type HostSaveFailureReason = 'quota' | 'permission' | 'other'

export type HostSaveState = {
  readonly phase: 'idle' | 'failed' | 'retrying' | 'recovered'
  readonly failures: number
  readonly lastSavedAt: number | undefined
  readonly nextRetryAt: number | undefined
  readonly reason: HostSaveFailureReason
  readonly chunk: number
  readonly total: number
}

export type HostSaveEvent =
  | { readonly type: 'start' }
  | { readonly type: 'progress'; readonly chunk: number; readonly total: number }
  | { readonly type: 'success'; readonly at: number }
  | { readonly type: 'failure'; readonly now: number; readonly reason: HostSaveFailureReason }

export const initialHostSaveState: HostSaveState = {
  phase: 'idle', failures: 0, lastSavedAt: undefined, nextRetryAt: undefined,
  reason: 'other', chunk: 0, total: 0,
}

export const retryDelaySeconds = (failures: number): number =>
  Math.min(300, 30 * 2 ** Math.min(Math.max(failures - 1, 0), 4))

export const transitionHostSave = (state: HostSaveState, event: HostSaveEvent): HostSaveState => {
  switch (event.type) {
    case 'start':
      return state.failures === 0 ? state : { ...state, phase: 'retrying', nextRetryAt: undefined, chunk: 0, total: 0 }
    case 'progress':
      return state.phase === 'retrying' ? { ...state, chunk: event.chunk, total: event.total } : state
    case 'success':
      return { ...state, phase: state.failures === 0 ? 'idle' : 'recovered', failures: 0, lastSavedAt: event.at, nextRetryAt: undefined }
    case 'failure': {
      const failures = state.failures + 1
      return { ...state, phase: 'failed', failures, reason: event.reason, nextRetryAt: event.now + retryDelaySeconds(failures) }
    }
  }
}

export const formatRetryIn = (seconds: number): string => {
  const remaining = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
}

export const formatLastSaved = (language: string, savedAt: number, now: number): { readonly time: string; readonly relative: string } => {
  const seconds = Math.max(0, Math.floor((now - savedAt) / 1000))
  const [value, unit] = seconds < 60 ? [-seconds, 'second'] as const
    : seconds < 3600 ? [-Math.floor(seconds / 60), 'minute'] as const
      : seconds < 86400 ? [-Math.floor(seconds / 3600), 'hour'] as const
        : [-Math.floor(seconds / 86400), 'day'] as const
  return {
    time: new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(savedAt),
    relative: new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(value, unit),
  }
}
