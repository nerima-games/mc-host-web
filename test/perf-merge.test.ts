import { describe, expect, it } from 'vitest'
import { checks, type Run } from '../perf/contract'
import { decodeRuns, mergeRuns } from '../scripts/perf/merge-runs'

const load = { start: 1, end: 2, samples: [{ at: 1, one: 2, five: 2 }, { at: 2, one: 2, five: 2 }] }
const power = { source: 'pmset -g log', first: 0, start: 1, end: 2, coverage: 'verified', overlap: false, valid: true, error: null }

const run: Run = {
  load, power,
  id: 'R6', commit: 'a', runId: 'one', measuredAt: 1, value: 0, gpu: 'verified', scenario: 'verified', servedBuildVerified: true, valid: true,
  environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] },
  conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' },
}
const soaks = (count: number): Array<Run> => Array.from({ length: count }, (_, index) => ({ ...run, runId: String(index) }))

describe('performance merge', () => {
  it('keeps R5 and R6 of one run, and frame metrics only from the frame directory', () => {
    const frame: Run = { ...run, id: 'R3', distance: 5 }
    expect(mergeRuns({ frames: [frame, run], soaks: [run, { ...run, id: 'R5' }, frame] }).map((entry) => entry.id)).toEqual(['R3', 'R6', 'R5'])
  })

  it('refuses a repeated metric and a sixth eligible soak', () => {
    expect(() => mergeRuns({ frames: [], soaks: [run, run] })).toThrow('duplicate run')
    expect(mergeRuns({ frames: [], soaks: soaks(5) })).toHaveLength(5)
    expect(() => mergeRuns({ frames: [], soaks: soaks(6) })).toThrow('more than 5')
  })

  it('counts a failed run it cannot otherwise verify, only from the real target', () => {
    const failed: Run = { ...run, runId: 'failed', value: 1, observedFailures: 1, conditions: { ...run.conditions, realInput: 'unset' } }
    const verdict = (entry: Run) => checks({ commit: 'a', now: 2, runs: mergeRuns({ frames: [], soaks: [entry] }) }).find((check) => check.id === 'perf/R6')?.verdict
    expect(verdict(failed)).toBe('fail')
    expect(verdict({ ...failed, environment: { ...failed.environment, backend: 'swiftshader' } })).toBe('unmeasurable')
    expect(() => mergeRuns({ frames: [], soaks: [...soaks(5), failed] })).toThrow('more than 5')
  })

  it('does not count another commit towards a pass', () => {
    const merged = mergeRuns({ frames: [], soaks: soaks(5).map((entry) => ({ ...entry, commit: 'old' })) })
    expect(checks({ commit: 'a', now: 2, runs: merged }).find((check) => check.id === 'perf/R6')?.verdict).toBe('unmeasurable')
  })

  it('rejects a result file that is not a list of runs', () => {
    expect(decodeRuns(JSON.stringify([run]))).toEqual([run])
    expect(() => decodeRuns(JSON.stringify([{ ...run, value: 'zero' }]))).toThrow()
  })

  it('retains malformed observation evidence so the verdict can invalidate the run', () => {
    const incomplete = { ...run, load: { start: 1 }, power: {} }
    expect(decodeRuns(JSON.stringify([incomplete]))).toEqual([incomplete])
  })
})
