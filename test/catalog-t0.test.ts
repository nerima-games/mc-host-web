import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCatalog } from '../e2e/catalog/cases/generate.ts'
import { caseResults, catalogChecks } from '../scripts/status/catalog-to-status.ts'
import { T0_CASES, judgeT0 } from '../scripts/status/t0-records.ts'

const commit = 'a'.repeat(40)
const teleport = { ringMs: 4000, nearMs: 500, falls: 0 }
const measuredAt = '2026-12-15T00:00:00.000Z'
const now = '2026-12-15T01:00:00.000Z'
const loadStart = Date.parse('2026-12-14T23:59:59.000Z')
const load = { start: loadStart, end: loadStart + 1_000, samples: [
  { at: loadStart, one: 3, five: 3 }, { at: loadStart + 1_000, one: 3, five: 3 },
] }
const power = { source: 'pmset -g log', start: load.start, end: load.end, first: loadStart - 1, coverage: 'verified', overlap: false, valid: true, error: null }
const conditions = { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' }
const good: Readonly<Record<string, Record<string, unknown>>> = {
  P01: { p99Ms: 30, longTasks: 0, renderedColumns: 121 },
  P02: { p99Ms: 40, longTasks: 0, renderedColumns: 289 },
  P04: { teleports: [teleport, teleport, teleport, teleport] },
  P10: { durationMinutes: 120, startHeapBytes: Array(60).fill(100), endHeapBytes: Array(60).fill(140) },
  'save-quit': { saveAndQuitP95Ms: 2000, dirtyChunks: 500 },
}
const run = (scenario: string, index: number, renderDistance = scenario === 'P02' ? 8 : 5) => ({
  scenario,
  runId: `${scenario}-${String(index)}`,
  commit,
  measuredAt,
  failure: null,
  renderDistance,
  conditions,
  gpu: 'verified',
  scenarioCheck: 'verified',
  servedBuildVerified: true,
  machine: 'Apple M4 Max',
  renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)',
  chromeArguments: ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--use-angle=metal'],
  viewport: { width: 1280, height: 720 },
  load1: { before: 3, peak: 30, after: 30 },
  load,
  power,
  metrics: good[scenario]!,
})
/** Five conforming runs, at both render distances for the teleport scenario. */
const five = (scenario: string) => Array.from({ length: 5 }, (_, index) => run(scenario, index))
  .concat(scenario === 'P04' ? Array.from({ length: 5 }, (_, index) => run(scenario, index + 5, 8)) : [])
const all = () => Object.keys(good).flatMap(five)
const t0 = (runs: readonly unknown[]) => ({ commit, now, records: { schema: 't0/v1', runs } })
const verdictOf = (runs: readonly unknown[], id: string) => judgeT0(t0(runs)).get(id)?.verdict
/** Five runs of one scenario with the first one replaced. */
const withFirst = (scenario: string, change: Record<string, unknown>) =>
  five(scenario).map((item, index) => (index === 0 ? { ...item, ...change } : item))

describe('T0 records', () => {
  const catalog = loadCatalog()

  it('names only catalog cases', () => {
    const ids = catalog.cases.map((item) => item.id)
    expect(Object.keys(T0_CASES).filter((id) => !ids.includes(id))).toEqual([])
  })

  it('passes the documented cases on five conforming runs, and never one without a pass value', () => {
    expect([...judgeT0(t0(all()))].map(([id, result]) => [id, result.verdict])).toEqual([
      ['t1/R-08', 'pass'], ['t1/W-02', 'pass'], ['t1/W-03', 'pass'], ['t1/W-04', 'pass'],
      ['t1/W-05', 'unmeasurable'], ['t1/W-06', 'unmeasurable'], ['t1/Z-04', 'unmeasurable'],
    ])
  })

  it.each([
    ['no commit', { commit: undefined }],
    ['another commit', { commit: 'b'.repeat(40) }],
    ['no machine', { machine: undefined }],
    ['another machine', { machine: 'Apple M2' }],
    ['SwiftShader', { renderer: 'ANGLE (Google, SwiftShader)' }],
    ['vsync left on', { chromeArguments: [] }],
    ['another screen', { viewport: { width: 1920, height: 1080 } }],
    ['no load', { load1: undefined }],
    ['no peak load', { load1: { before: 3, after: 3 } }],
    ['load over 30 afterwards', { load1: { before: 3, peak: 3, after: 30.1 } }],
    ['load over 30 while measuring', { load1: { before: 3, peak: 31, after: 3 } }],
    ['no power log', { power: undefined }],
    ['a sleep during the run', { power: { overlap: true } }],
    ['a sleep that cannot be ruled out', { power: { overlap: null } }],
    ['no runId', { runId: '' }],
    ['no metrics', { metrics: undefined }],
    ['columns still missing', { metrics: { ...good['P01'], renderedColumns: 120 } }],
    ['a repeated runId', { runId: 'P01-1' }],
    ['no conditions', { conditions: undefined }],
    ['the pose not fixed', { conditions: { ...conditions, fixedPose: 'unset' } }],
    ['adaptive quality not frozen', { conditions: { ...conditions, freezeAdaptive: 'unset' } }],
    ['no teleport control', { conditions: { ...conditions, teleport: 'unset' } }],
    ['no real input', { conditions: { ...conditions, realInput: 'unset' } }],
    ['an unverified GPU', { gpu: 'unverified' }],
    ['an unverified scenario', { scenarioCheck: 'unverified' }],
    ['an unverified served build', { servedBuildVerified: false }],
    ['no render distance', { renderDistance: undefined }],
    ['another render distance', { renderDistance: 8 }],
    ['no measurement time', { measuredAt: undefined }],
    ['a measurement older than 48 hours', { measuredAt: '2026-12-13T00:59:59.000Z' }],
    ['a measurement from the future', { measuredAt: '2026-12-15T02:00:00.000Z' }],
    ['no failure field', { failure: undefined }],
    ['an empty failure', { failure: '' }],
  ])('cannot measure with %s', (_, change) => {
    expect(verdictOf([...withFirst('P01', change), ...five('P02')], 't1/W-02')).toBe('unmeasurable')
  })

  it('needs exactly five usable runs, replacing only those a busy or sleeping machine spoiled', () => {
    const busy = { ...run('P10', 9), load1: { before: 99, peak: 99, after: 99 } }
    expect(verdictOf([...five('P10'), busy], 't1/W-04')).toBe('pass')
    expect(verdictOf([...five('P10'), { ...busy, failure: 'crash' }], 't1/W-04')).toBe('pass')
    expect(verdictOf(five('P10').slice(1), 't1/W-04')).toBe('unmeasurable')
    expect(verdictOf([...five('P10'), run('P10', 5)], 't1/W-04')).toBe('unmeasurable')
    // A record that is merely incomplete is not replaceable: it may be a run that went wrong.
    expect(verdictOf([...five('P10'), { ...run('P10', 9), metrics: {} }], 't1/W-04')).toBe('unmeasurable')
    expect(judgeT0(t0(withFirst('P10', { load1: { before: 31, peak: 3, after: 3 } }))).get('t1/W-04')?.reason)
      .toBe('P10: 条件を満たす 5 回がそろわない（使える記録 4 回）。除外 1 回: 負荷の 1 分平均が 30 超')
  })

  it.each([
    ['t1/W-04', 'P10', { durationMinutes: 95, startHeapBytes: Array(60).fill(100), endHeapBytes: Array(60).fill(1000) }],
    ['t1/W-03', 'P04', { teleports: [teleport, teleport, teleport, { nearMs: 500, falls: 0 }] }],
    ['t1/R-08', 'save-quit', undefined],
  ])('fails %s on a failed %s run beside five good ones', (id, scenario, metrics) => {
    expect(verdictOf([...five(scenario), { ...run(scenario, 99), failure: 'did not finish', metrics }], id)).toBe('fail')
  })

  it('replaces a run that slept but not one whose sleep cannot be ruled out', () => {
    const sixth = run('P10', 9)
    expect(verdictOf([...five('P10'), { ...sixth, power: { overlap: true } }], 't1/W-04')).toBe('pass')
    expect(verdictOf([...five('P10'), { ...sixth, power: { overlap: null } }], 't1/W-04')).toBe('unmeasurable')
  })

  it.each([
    ['crashed', { failure: 'crash at 95 min' }, 'fail'],
    ['ended at ten times the heap', { metrics: { ...good['P10'], endHeapBytes: Array(60).fill(1000) } }, 'unmeasurable'],
  ])('does not ignore a sixth run that %s with the sleep unchecked', (_, change, verdict) => {
    for (const power of [{ overlap: null }, {}, undefined]) {
      expect(verdictOf([...five('P10'), { ...run('P10', 9), ...change, power }], 't1/W-04')).toBe(verdict)
    }
  })

  it('needs the teleports at render distances 5 and 8', () => {
    expect(verdictOf(five('P04').slice(0, 5), 't1/W-03')).toBe('unmeasurable')
  })

  it.each([
    ['exactly 3 s', { saveAndQuitP95Ms: 3000, dirtyChunks: 500 }, 'pass'],
    // One press over the limit fails although the median of the five passes.
    ['one run over 3 s', { saveAndQuitP95Ms: 3001, dirtyChunks: 500 }, 'fail'],
    ['one run that changed too few chunks', { saveAndQuitP95Ms: 2000, dirtyChunks: 499 }, 'unmeasurable'],
    ['one run that does not say how many chunks changed', { saveAndQuitP95Ms: 2000 }, 'unmeasurable'],
    ['one run without a time', { dirtyChunks: 500 }, 'unmeasurable'],
  ])('judges Save and Quit with %s', (_, metrics, verdict) => {
    expect(verdictOf(withFirst('save-quit', { metrics }), 't1/R-08')).toBe(verdict)
  })

  it('needs five runs of Save and Quit', () => {
    expect(verdictOf(five('save-quit').slice(1), 't1/R-08')).toBe('unmeasurable')
  })

  it('dates a stream by its oldest T0 run', () => {
    const only = { cases: catalog.cases.filter((item) => item.id === 't1/W-04') }
    const check = catalogChecks([], now, only, t0(all())).find((entry) => entry.id === 'catalog/S15')
    expect(check).toMatchObject({ verdict: 'pass', measuredAt })
  })

  it.each([
    ['t1/W-03', 'P04', { teleports: [teleport, teleport, teleport] }, 'unmeasurable'],
    ['t1/W-03', 'P04', { teleports: [teleport, teleport, teleport, { ...teleport, ringMs: 5001 }] }, 'fail'],
    ['t1/W-03', 'P04', { teleports: [teleport, teleport, teleport, { ...teleport, nearMs: 1001 }] }, 'fail'],
    ['t1/W-03', 'P04', { teleports: [teleport, teleport, teleport, { ...teleport, falls: 1 }] }, 'fail'],
    ['t1/W-04', 'P10', { ...good['P10'], durationMinutes: 119 }, 'unmeasurable'],
    ['t1/W-04', 'P10', { ...good['P10'], endHeapBytes: Array(59).fill(140) }, 'unmeasurable'],
    // One run more than 10% over the limit fails the case even though the median passes.
    ['t1/W-04', 'P10', { ...good['P10'], endHeapBytes: Array(60).fill(166) }, 'fail'],
  ])('judges %s from %s %j as %s', (id, scenario, metrics, verdict) => {
    expect(verdictOf(withFirst(scenario, { metrics }), id)).toBe(verdict)
  })

  it('fails W-02 on one long task or a slow median, and needs both render distances', () => {
    const longTask = withFirst('P01', { metrics: { ...good['P01'], longTasks: 1 } })
    expect(verdictOf([...longTask, ...five('P02')], 't1/W-02')).toBe('fail')
    const slow = five('P02').map((item) => ({ ...item, metrics: { ...good['P02'], p99Ms: 51 } }))
    expect(verdictOf([...five('P01'), ...slow], 't1/W-02')).toBe('fail')
    expect(verdictOf(five('P01'), 't1/W-02')).toBe('unmeasurable')
    expect(verdictOf(longTask, 't1/W-02')).toBe('fail')
  })

  it('refuses a file it cannot attribute to cases', () => {
    expect(() => judgeT0({ ...t0([]), records: [] })).toThrow('t0/v1')
    expect(() => judgeT0(t0([{ scenario: 'P99' }]))).toThrow('no known scenario')
    expect(() => judgeT0({ ...t0([]), commit: 'abc' })).toThrow('full commit')
  })

  it('takes a T0 case from the records alone, not from a tagged CI test', () => {
    const tagged = { suites: [{ specs: [{ tags: ['catalog:t1/W-03'], tests: [{ status: 'expected', results: [{ status: 'passed' }] }] }] }] }
    const find = (results: ReturnType<typeof caseResults>) => results.find((result) => result.id === 't1/W-03')?.verdict
    expect(find(caseResults([tagged], catalog))).toBe('not-run')
    expect(find(caseResults([tagged], catalog, t0(all())))).toBe('pass')
  })

  it('reports a stream unmeasurable only when nothing in it failed or did not run', () => {
    const only = { cases: catalog.cases.filter((item) => item.id === 't1/W-06' || item.id === 't1/W-04') }
    const check = catalogChecks([], '2026-12-15T00:00:00Z', only, t0(all())).find((entry) => entry.id === 'catalog/S15')
    expect(check).toMatchObject({ verdict: 'unmeasurable', value: 1 })
    expect(check?.reason).toContain('測れない: t1/W-06（CPU を 4 倍遅くしたときの合格値が仕様に無い）')
  })

  // The nightly job runs these scripts with plain node, without installed packages.
  it('reads the records from the command line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-t0-'))
    try {
      const records = join(dir, 't0.json')
      const report = join(dir, 'report.json')
      const recent = new Date().toISOString()
      writeFileSync(records, JSON.stringify(t0(all().map((item) => ({ ...item, measuredAt: recent }))).records))
      writeFileSync(report, JSON.stringify({ suites: [] }))
      const output = execFileSync(process.execPath, ['scripts/status/catalog-to-status.ts', '--t0', records, '--commit', commit, report], { encoding: 'utf8' })
      expect(output).toContain('S15\tt1/W-04\tpass')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
