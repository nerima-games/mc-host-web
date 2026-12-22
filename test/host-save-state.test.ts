import { describe, expect, it } from 'vitest'
import { formatLastSaved, formatRetryIn, initialHostSaveState, retryDelaySeconds, transitionHostSave } from '../apps/web/entrypoints/host-save-state'

describe('host save state', () => {
  it('tracks failures, retry progress and recovery without inventing a previous save', () => {
    const failed = transitionHostSave(initialHostSaveState, { type: 'failure', now: 10, reason: 'quota' })
    expect(failed).toMatchObject({ phase: 'failed', failures: 1, nextRetryAt: 40, lastSavedAt: undefined, reason: 'quota' })
    const retrying = transitionHostSave(failed, { type: 'start' })
    expect(transitionHostSave(retrying, { type: 'progress', chunk: 2, total: 3 })).toMatchObject({ phase: 'retrying', chunk: 2, total: 3 })
    const failedAgain = transitionHostSave(retrying, { type: 'failure', now: 20, reason: 'other' })
    expect(failedAgain).toMatchObject({ failures: 2, nextRetryAt: 80 })
    const recovered = transitionHostSave(retrying, { type: 'success', at: 1234 })
    expect(recovered).toMatchObject({ phase: 'recovered', failures: 0, lastSavedAt: 1234, nextRetryAt: undefined })
    expect(transitionHostSave(recovered, { type: 'success', at: 2345 }).phase).toBe('idle')
  })

  it('caps retry delays and formats countdowns', () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelaySeconds)).toEqual([30, 60, 120, 240, 300, 300])
    expect([301, 60, 0.1, -1].map(formatRetryIn)).toEqual(['5:01', '1:00', '0:01', '0:00'])
  })

  it('formats the actual last save time and relative age', () => {
    const result = formatLastSaved('en', 0, 120_000)
    expect(result.time).toBe(new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(0))
    expect(result.relative).toBe('2 minutes ago')
  })
})
