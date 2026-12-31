import { describe, expect, it, vi } from 'vitest'

import { automaticSaveOf } from '../apps/web/qa-perf'
import { afterPress, recordRuns } from '../scripts/perf/save-quit-run'
import { judgeT0 } from '../scripts/status/t0-records'

describe('Save and Quit measurement run', () => {
  it('stops automatic saves only in a perf-debug page that asks for it', () => {
    const flush = vi.fn()
    const automatic = (save: () => void): void => save()
    automaticSaveOf(true, '?session=a&holdAutosave=1', automatic)(flush)
    expect(flush).not.toHaveBeenCalled()
    automaticSaveOf(true, '?session=a', automatic)(flush)
    automaticSaveOf(false, '?session=a&holdAutosave=1', automatic)(flush)
    expect(flush).toHaveBeenCalledTimes(2)
  })

  it('records what broke after the press', async () => {
    await expect(afterPress(async () => { throw new Error('Target page crashed\nstack') }))
      .resolves.toBe('保存して終了を記録できない: Error: Target page crashed')
  })

  it('writes a run that breaks as a failed one and goes on', async () => {
    const written: string[][] = []
    let measured = 0
    const measure = async (): Promise<string> => {
      measured += 1
      if (measured === 2) throw new Error('Target crashed\nstack')
      return `run ${String(measured)}`
    }
    await recordRuns(3, measure, async (failure) => failure, async (runs) => { written.push([...runs]) })
    const failed = 'run を最後まで測れない: Error: Target crashed'
    expect(written).toEqual([['run 1'], ['run 1', failed], ['run 1', failed, 'run 3']])
  })

  it('has the aggregator fail the case for a run that broke before it had conditions', () => {
    const commit = 'a'.repeat(40)
    const start = Date.parse('2026-12-22T23:59:58Z')
    const load = { start, end: start + 1_000, samples: [{ at: start, one: 2, five: 2 }, { at: start + 1_000, one: 2, five: 2 }] }
    const power = { source: 'pmset -g log', first: start - 1, start: load.start, end: load.end, coverage: 'verified', overlap: false, valid: true, error: null }
    const run = { scenario: 'save-quit', runId: 'broke', commit, load, load1: { before: 2, peak: 2, after: 2 }, power, failure: '保存が時間内に終わらない', metrics: {} }
    const results = judgeT0({ commit, now: '2026-12-23T00:00:00Z', records: { schema: 't0/v1', runs: [run] } })
    expect(results.get('t1/R-08')?.verdict).toBe('fail')
  })
})
