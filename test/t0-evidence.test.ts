import { expect, it } from 'vitest'
import { judgeT0 } from '../scripts/status/t0-records'

it('retains a failed run when load and sleep evidence is missing', () => {
  const commit = 'a'.repeat(40)
  const result = judgeT0({
    commit,
    now: '2026-12-29T00:00:00.000Z',
    records: { schema: 't0/v1', runs: [{ scenario: 'save-quit', commit, failure: 'save failed' }] },
  })
  expect(result.get('t1/R-08')?.verdict).toBe('fail')
})

it('invalidates a failed run when five-minute load reaches the limit', () => {
  const commit = 'a'.repeat(40)
  const start = Date.parse('2026-12-28T23:59:59.000Z')
  const load = { start, end: start + 1_000, samples: [
    { at: start, one: 3, five: 32 },
    { at: start + 1_000, one: 3, five: 32 },
  ] }
  const power = { source: 'pmset -g log', coverage: 'verified', overlap: false, valid: true, error: null, first: start - 1, start: load.start, end: load.end }
  const result = judgeT0({
    commit,
    now: '2026-12-29T00:00:00.000Z',
    records: { schema: 't0/v1', runs: [{ scenario: 'save-quit', commit, load, power, failure: 'save failed' }] },
  })
  expect(result.get('t1/R-08')?.verdict).toBe('unmeasurable')
})

it('uses only runs with complete load and power evidence for a save verdict', () => {
  const commit = 'a'.repeat(40)
  const start = Date.parse('2026-12-28T23:59:59.000Z')
  const load = { start, end: start + 1_000, samples: [
    { at: start, one: 30, five: 31.9 }, { at: start + 1_000, one: 30, five: 31.9 },
  ] }
  const power = { source: 'pmset -g log', coverage: 'verified', overlap: false, valid: true, error: null, first: start - 1, start, end: load.end }
  const good = Array.from({ length: 5 }, (_, index) => ({
    scenario: 'save-quit', runId: String(index), commit, measuredAt: '2026-12-29T00:00:00.000Z', failure: null,
    load, power, load1: { before: 30, peak: 30, after: 30 },
    machine: 'Apple M4 Max', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)',
    chromeArguments: ['--disable-frame-rate-limit', '--disable-gpu-vsync'], viewport: { width: 1280, height: 720 },
    gpu: 'verified', scenarioCheck: 'verified', servedBuildVerified: true,
    conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' },
    metrics: { saveAndQuitP95Ms: 3_000, dirtyChunks: 500 },
  }))
  const verdict = (runs: readonly unknown[]) => judgeT0({ commit, now: '2026-12-29T01:00:00.000Z', records: { schema: 't0/v1', runs } }).get('t1/R-08')?.verdict
  expect(verdict(good)).toBe('pass')
  expect(verdict([{ ...good[0], load: undefined }, ...good.slice(1)])).toBe('unmeasurable')
  expect(verdict([...good, { ...good[0], runId: 'invalid', power: undefined, failure: 'failed' }])).toBe('fail')
  expect(verdict([...good, { ...good[0], runId: 'invalid', power: undefined }])).toBe('unmeasurable')
})
