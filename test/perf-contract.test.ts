import { describe, expect, it } from 'vitest'
import { frameMetrics, heapRatio, summarize, sleepOverlap, checks, classifyRun, type Run } from '../perf/contract'

const load = { start: 1, end: 2, samples: [{ at: 1, one: 2, five: 2 }, { at: 2, one: 2, five: 2 }] }
const power = { source: 'pmset -g log', first: 0, start: 1, end: 2, coverage: 'verified', overlap: false, valid: true, error: null }
const evidence = { load, power }

describe('performance contract', () => {
  it('computes fps and nearest-rank p99 from monotonic frame timestamps', () => {
    expect(frameMetrics([0, 10, 30, 60])).toEqual({ fps: 50, p99: 30 })
    expect(frameMetrics([0, 0, 10])).toEqual({ fps: 200, p99: 10 })
    for (const samples of [[], [0], [0, 0], [1, 0], [0, Number.NaN]]) {
      expect(frameMetrics(samples)).toBeUndefined()
    }
  })
  it('requires 60 positive samples per heap window', () => {
    expect(heapRatio(Array(60).fill(10), Array(60).fill(15))).toBe(1.5)
    expect(heapRatio(Array(59).fill(10), Array(60).fill(15))).toBeUndefined()
    expect(heapRatio(Array(60).fill(0), Array(60).fill(15))).toBeUndefined()
  })
  it('requires five valid runs and includes the worst boundary', () => {
    expect(summarize([65, 65, 65, 65], 65, 'min').verdict).toBe('unmeasurable')
    expect(summarize([58.5, 65, 65, 65, 65], 65, 'min').verdict).toBe('pass')
    expect(summarize([58.49, 65, 65, 65, 65], 65, 'min').verdict).toBe('fail')
    expect(summarize([50, 50, 50, 50, 55], 50, 'max').verdict).toBe('pass')
    expect(summarize([50, 50, 50, 50, 55.01], 50, 'max').verdict).toBe('fail')
  })
  it('detects sleep spanning the measurement, including a wake during it', () => {
    expect(sleepOverlap([{ at: 10, kind: 'sleep' }, { at: 30, kind: 'wake' }], 20, 40)).toBe(true)
    expect(sleepOverlap([{ at: 10, kind: 'sleep' }, { at: 19, kind: 'wake' }], 20, 40)).toBe(false)
    expect(sleepOverlap([{ at: 25, kind: 'sleep' }], 20, 40)).toBe(true)
    expect(sleepOverlap([], 20, 40)).toBeUndefined()
    expect(sleepOverlap([{ at: 25, kind: 'wake' }], 20, 40)).toBeUndefined()
    expect(sleepOverlap([{ at: 10, kind: 'wake' }, { at: 40, kind: 'sleep' }], 20, 40)).toBe(true)
    expect(sleepOverlap([{ at: 10, kind: 'wake' }, { at: 41, kind: 'sleep' }], 20, 40)).toBe(false)
  })
  it('never turns missing, stale or unverified GPU evidence into a pass', () => {
    const result = checks({ commit: 'a', now: 100_000_000, runs: [] })
    expect(result).toHaveLength(6)
    expect(result.every(check => check.verdict === 'missing' && !('value' in check))).toBe(true)
    expect(result.slice(3).map(check => check.reason)).toEqual(['測定結果がありません。', '測定結果がありません。', '測定結果がありません。'])
    const run = { id: 'R1' as const, commit: 'a', runId: 'one', measuredAt: 0, value: 100, gpu: 'unverified' as const, scenario: 'unverified' as const, servedBuildVerified: false, valid: true, conditions: { fixedPose: 'unset' as const, freezeAdaptive: 'unset' as const, teleport: 'unset' as const, realInput: 'unset' as const }, environment: { backend: 'metal' as const, chromeArguments: [], renderer: 'Metal', vendor: null, userAgent: '' } }
    expect(checks({ commit: 'a', now: 100_000_000, runs: Array(5).fill(run) })[0]?.verdict).toBe('unmeasurable')
  })
})

it('classifies every missing condition and backend without counting invalid runs', () => {
  const run: Run = {
    ...evidence,
    id: 'R1', commit: 'a', runId: 'one', measuredAt: 1, value: 65, gpu: 'verified', scenario: 'verified', servedBuildVerified: true, valid: true,
    environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] },
    conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' },
  }
  expect(classifyRun(run)).toBe('eligible')
  for (const key of ['fixedPose', 'freezeAdaptive', 'teleport', 'realInput'] as const) {
    expect(classifyRun({ ...run, conditions: { ...run.conditions, [key]: 'unset' } }), key).toBe('reference')
  }
  for (const backend of ['unverified', 'swiftshader'] as const) {
    expect(classifyRun({ ...run, environment: { ...run.environment, backend } })).toBe('reference')
  }
  expect(classifyRun({ ...run, gpu: 'unverified' })).toBe('reference')
  expect(classifyRun({ ...run, scenario: 'unverified' })).toBe('reference')
  expect(classifyRun({ ...run, servedBuildVerified: false })).toBe('reference')
  expect(classifyRun({ ...run, valid: false })).toBe('invalid')
  expect(classifyRun({ ...run, load: undefined })).toBe('invalid')
  expect(classifyRun({ ...run, power: undefined })).toBe('invalid')
  expect(classifyRun({ ...run, power: { ...power, overlap: true } })).toBe('invalid')
  const five = Array.from({ length: 5 }, (_, index) => ({ ...run, runId: String(index) }))
  expect(checks({ commit: 'a', now: 2, runs: five })[0]?.verdict).toBe('pass')
  expect(checks({ commit: 'a', now: 2, runs: five.map(item => ({ ...item, value: 50 })) })[0]?.verdict).toBe('fail')
  expect(checks({ commit: 'a', now: 2, runs: Array(5).fill(run) })[0]?.verdict).toBe('unmeasurable')
  expect(checks({ commit: 'a', now: 2, runs: five.map(item => ({ ...item, conditions: { ...item.conditions, fixedPose: 'unset' as const } })) })[0]?.verdict).toBe('unmeasurable')
})

it('applies each distance threshold and excludes ineligible runs', () => {
  const base: Run = { ...evidence, id: 'R1', commit: 'a', runId: '', measuredAt: 100_000_000, value: 65, gpu: 'verified', scenario: 'verified', servedBuildVerified: true, valid: true, environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] }, conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' } }
  const five = (overrides: Partial<Run>) => Array.from({ length: 5 }, (_, index) => ({ ...base, ...overrides, runId: String(index) }))
  const verdict = (runs: ReadonlyArray<Run>, index = 0) => checks({ commit: 'a', now: 100_000_000, runs })[index]?.verdict
  expect(verdict(five({ value: 64.99 }))).toBe('fail')
  expect(verdict(five({ id: 'R2', value: 41.69 }), 1)).toBe('fail')
  expect(verdict(five({ id: 'R2', value: 41.7 }), 1)).toBe('pass')
  expect(verdict(five({ commit: 'b' }))).toBe('unmeasurable')
  expect(verdict(five({ measuredAt: 100_000_000 - 48 * 60 * 60 * 1000 - 1 }))).toBe('unmeasurable')
  expect(verdict(five({ measuredAt: 100_000_001 }))).toBe('unmeasurable')
  expect(verdict(five({ value: 0 }))).toBe('unmeasurable')
  expect(verdict(five({}).map((run, i) => i === 0 ? { ...run, runId: '' } : run))).toBe('unmeasurable')
  const r3 = [...five({ id: 'R3', distance: 5, value: 50 }), ...five({ id: 'R3', distance: 8, value: 50 })]
  expect(verdict(r3, 2)).toBe('pass')
  expect(verdict(r3.slice(0, 9), 2)).toBe('unmeasurable')
  expect(verdict(r3.map(run => run.distance === 8 ? { ...run, value: 51 } : run), 2)).toBe('fail')
  expect(checks({ commit: 'a', now: 100_000_000, runs: five({ valid: false }) })[0]?.reason).toContain('無効')
  expect(checks({ commit: 'a', now: 100_000_000, runs: five({ gpu: 'unverified' }) })[0]?.reason).toContain('参考値')
  expect(checks({ commit: 'a', now: 100_000_000, runs: five({ commit: 'b' }) })[0]?.reason).toContain('別 commit')
  expect(checks({ commit: 'a', now: 100_000_000, runs: five({ measuredAt: 100_000_000 - 48 * 60 * 60 * 1000 - 1 }) })[0]?.reason).toContain('48 時間超過')
  expect(checks({ commit: 'a', now: 100_000_000, runs: r3.slice(0, 9) })[2]?.reason).toContain('条件を満たす5回がありません')
  expect(checks({ commit: 'a', now: 100_000_000, runs: r3.map(run => run.distance === 8 ? { ...run, value: 51 } : run) })[2]?.reason).toContain('基準を超えた')
})

it('decides R4 only from five runs at both distances, each direction within five seconds', () => {
  const base: Run = { ...evidence, id: 'R4', commit: 'a', runId: '', measuredAt: 1, value: 5, movement: { north: 5, east: 5, south: 5, west: 5 }, gpu: 'verified', scenario: 'verified', servedBuildVerified: true, valid: true, environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] }, conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' } }
  const runs = ([5, 8] as const).flatMap(distance => Array.from({ length: 5 }, (_, index) => ({ ...base, distance, runId: `${distance}-${index}` })))
  const r4 = (input: ReadonlyArray<Run>) => checks({ commit: 'a', now: 2, runs: input })[3]
  expect(r4(runs)).toMatchObject({ verdict: 'pass', value: 5 })
  expect(r4(runs.slice(0, 9))?.verdict).toBe('unmeasurable')
  expect(r4(runs.map((run, index) => index === 9 ? { ...run, value: 5.01, movement: { north: 5, east: 5, south: 5, west: 5.01 } } : run))).toMatchObject({ verdict: 'fail', value: 5.01, reason: '基準を超えた。' })
  expect(r4(runs.map((run, index) => index === 0 ? { ...run, runId: '5-1' } : run))?.verdict).toBe('unmeasurable')
  expect(r4(runs.map(({ movement: _movement, ...run }) => run))?.verdict).toBe('unmeasurable')
})

describe('soak metrics', () => {
  const run: Run = {
    ...evidence,
    id: 'R6', commit: 'a', runId: 'one', measuredAt: 1, value: 0, gpu: 'verified', scenario: 'verified', servedBuildVerified: true, valid: true,
    environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] },
    conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' },
  }
  const five = (id: 'R5' | 'R6', values: ReadonlyArray<number>): Array<Run> => values.map((value, index) => ({ ...run, id, value, runId: String(index) }))
  const resultOf = (id: string, runs: ReadonlyArray<Run>) => checks({ commit: 'a', now: 2, runs }).find((check) => check.id === `perf/${id}`)

  it('passes R6 on five runs without a failure and fails it on a single run with one', () => {
    expect(resultOf('R6', five('R6', [0, 0, 0, 0, 0]))).toMatchObject({ value: 0, verdict: 'pass' })
    expect(resultOf('R6', five('R6', [0, 0, 0, 0]))?.verdict).toBe('unmeasurable')
    expect(resultOf('R6', five('R6', [1]))).toMatchObject({ value: 1, verdict: 'fail' })
    expect(resultOf('R6', five('R6', [1]).map((entry) => ({ ...entry, scenario: 'unverified' as const })))?.verdict).toBe('unmeasurable')
  })

  it('retains R6 failures and blocks a pass when evidence is missing', () => {
    const good = five('R6', [0, 0, 0, 0, 0])
    const extra = { ...run, runId: 'extra', valid: false }
    expect(resultOf('R6', [...good, { ...extra, power: undefined, value: 1, observedFailures: 1 }])?.verdict).toBe('fail')
    expect(resultOf('R6', [...good, { ...extra, load: undefined, value: 1, observedFailures: 1 }])?.verdict).toBe('fail')
    expect(resultOf('R6', [...good, { ...extra, power: undefined }])?.verdict).toBe('unmeasurable')
    expect(resultOf('R6', [...good, { ...extra, power: { ...power, overlap: true }, value: 1, observedFailures: 1 }])?.verdict).toBe('pass')
    expect(resultOf('R6', [...good, { ...extra, load: { ...load, samples: [{ at: 1, one: 1, five: 32 }] }, value: 1, observedFailures: 1 }])?.verdict).toBe('pass')
  })

  it('does not use an evidence-missing failure as an R5 sample', () => {
    for (const missing of [{ power: undefined }, { load: undefined }]) {
      const failed = { ...run, ...missing, runId: 'failed', valid: false, observedFailures: 1 }
      const r5 = [...five('R5', [1.2, 1.2, 1.2, 1.2]), { ...failed, id: 'R5' as const, value: 1.2 }]
      const r6 = [...five('R6', [0, 0, 0, 0]), { ...failed, id: 'R6' as const, value: 1 }]
      expect(resultOf('R5', r5)?.verdict).toBe('unmeasurable')
      expect(resultOf('R6', r6)?.verdict).toBe('fail')
    }
    expect(resultOf('R5', five('R5', [1.2, 1.2, 1.2, 1.2, 1.2]))?.verdict).toBe('pass')
    expect(resultOf('R6', five('R6', [0, 0, 0, 0, 0]))?.verdict).toBe('pass')
  })

  it('holds R5 to the median and the worst run', () => {
    expect(resultOf('R5', five('R5', [1.5, 1.5, 1.5, 1.5, 1.65]))).toMatchObject({ value: 1.5, verdict: 'pass' })
    expect(resultOf('R5', five('R5', [1.5, 1.5, 1.5, 1.5, 1.66]))?.verdict).toBe('fail')
    expect(resultOf('R5', five('R5', [1.51, 1.51, 1.51, 1, 1]))?.verdict).toBe('fail')
    expect(resultOf('R5', five('R5', [1, 1, 1, 1, 0]))?.verdict).toBe('unmeasurable')
  })
})
