/**
 * The T0 (operator's Mac) performance records the catalog aggregator accepts, as
 * `{ "schema": "t0/v1", "runs": [...] }`. Every run carries:
 *
 *   scenario, runId, commit, machine, renderer, chromeArguments,
 *   viewport: { width, height }, load1: { before, peak, after }, power: { valid }, metrics
 *
 * `load1.peak` is the highest 1-minute load seen while measuring, and `power.valid`
 * is false when the power log shows a sleep or does not cover the run (§7.2).
 *
 * and `metrics` per scenario (mc-compose docs/ux/80-performance.md §4.4, §6):
 *
 *   P01, P02   { p99Ms, longTasks, renderedColumns }
 *   P04        { teleports: [{ ringMs, nearMs, falls }] } (four of them)
 *   P10        { durationMinutes, startHeapBytes: [60 samples], endHeapBytes: [60 samples] }
 *   save-quit  { saveAndQuitP95Ms, dirtyChunks }
 */
import { heapRatio, summarize } from '../../perf/contract.ts'

export type T0Input = { readonly commit: string; readonly records: unknown }
export type T0Result = { readonly verdict: 'pass' | 'fail' | 'unmeasurable'; readonly reason?: string }

type Fields = Readonly<Record<string, unknown>>
/** `value` is judged against the scenario's limit over five runs; `violated` breaks a per-run condition. */
type Sample = { readonly value: number; readonly violated: boolean }
type Scenario = { readonly limit: number; readonly read: (metrics: Fields) => Sample | undefined }

// §1.1 and §2: the reference machine, its screen, the load ceiling and the Chrome flags.
const MACHINE = 'Apple M4 Max'
const RENDERER = /\bANGLE Metal Renderer: Apple M4 Max\b/
const CHROME_FLAGS = ['--disable-frame-rate-limit', '--disable-gpu-vsync']
const MAX_LOAD = 30
const RUNS = 5

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const measure = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const measures = (value: unknown): number[] | undefined =>
  Array.isArray(value) && value.every((item) => measure(item) !== undefined) ? value as number[] : undefined

const steady = (columns: number): Scenario => ({
  limit: 50,
  read: (metrics) => {
    const value = measure(metrics['p99Ms'])
    const longTasks = measure(metrics['longTasks'])
    // §1.1-3: a run that had not drawn every column of its render distance is not a measurement.
    if (value === undefined || longTasks === undefined || metrics['renderedColumns'] !== columns) return undefined
    return { value, violated: longTasks > 0 }
  },
})

type ScenarioId = 'P01' | 'P02' | 'P04' | 'P10' | 'save-quit'

const SCENARIOS: Readonly<Record<ScenarioId, Scenario>> = {
  P01: steady(121),
  P02: steady(289),
  P04: {
    limit: 5000,
    read: (metrics) => {
      const teleports = metrics['teleports']
      if (!Array.isArray(teleports) || teleports.length !== 4) return undefined
      const rings: number[] = []
      let violated = false
      for (const item of teleports as unknown[]) {
        if (!isFields(item)) return undefined
        const ring = measure(item['ringMs'])
        const near = measure(item['nearMs'])
        const falls = measure(item['falls'])
        if (ring === undefined || near === undefined || falls === undefined) return undefined
        rings.push(ring)
        // Every teleport has to meet these, not the median of them.
        violated ||= ring > 5000 || near > 1000 || falls > 0
      }
      return { value: Math.max(...rings), violated }
    },
  },
  P10: {
    limit: 1.5,
    read: (metrics) => {
      const minutes = measure(metrics['durationMinutes'])
      const start = measures(metrics['startHeapBytes'])
      const end = measures(metrics['endHeapBytes'])
      if (minutes === undefined || minutes < 120 || start === undefined || end === undefined) return undefined
      const value = heapRatio(start, end)
      return value === undefined ? undefined : { value, violated: false }
    },
  },
  'save-quit': {
    limit: 3000,
    read: (metrics) => {
      const value = measure(metrics['saveAndQuitP95Ms'])
      const chunks = measure(metrics['dirtyChunks'])
      return value === undefined || chunks === undefined || chunks < 500 ? undefined : { value, violated: false }
    },
  },
}

/**
 * The catalog cases judged on T0 and nowhere else: a shared CI runner's numbers
 * decide nothing (§2). A case without a documented pass value is never a pass.
 */
export const T0_CASES: Readonly<Record<string, readonly ScenarioId[] | { readonly noCriterion: string }>> = {
  't1/R-08': ['save-quit'],
  't1/W-02': ['P01', 'P02'],
  't1/W-03': ['P04'],
  't1/W-04': ['P10'],
  't1/W-05': { noCriterion: 'レッドストーンが多数のときの合格値が仕様に無い' },
  't1/W-06': { noCriterion: 'CPU を 4 倍遅くしたときの合格値が仕様に無い' },
  't1/Z-04': { noCriterion: 'Metal と SwiftShader の合格値が仕様に無い' },
}

const conditionDefects = (run: Fields, commit: string): string[] => {
  const viewport = isFields(run['viewport']) ? run['viewport'] : {}
  const load = isFields(run['load1']) ? run['load1'] : {}
  const loads = [measure(load['before']), measure(load['peak']), measure(load['after'])]
  const flags = Array.isArray(run['chromeArguments']) ? run['chromeArguments'] : []
  const defects: string[] = []
  if (typeof run['runId'] !== 'string' || run['runId'] === '') defects.push('runId が無い')
  if (run['commit'] !== commit) defects.push('commit が無いか、集計する commit と違う')
  if (run['machine'] !== MACHINE) defects.push(`機種が ${MACHINE} でない`)
  if (typeof run['renderer'] !== 'string' || !RENDERER.test(run['renderer'])) defects.push('GPU が M4 Max の Metal でない')
  if (!CHROME_FLAGS.every((flag) => flags.includes(flag))) defects.push('垂直同期を外す起動フラグが無い')
  if (viewport['width'] !== 1280 || viewport['height'] !== 720) defects.push('画面が 1280×720 でない')
  if (loads.some((value) => value === undefined)) defects.push('負荷の 1 分平均が無い')
  else if (loads.some((value) => value! > MAX_LOAD)) defects.push(`負荷の 1 分平均が ${String(MAX_LOAD)} 超`)
  if (!isFields(run['power']) || run['power']['valid'] !== true) defects.push('電源の記録が無いか、スリープした')
  return defects
}

const judgeScenario = (id: ScenarioId, runs: readonly Fields[], commit: string): T0Result => {
  const scenario = SCENARIOS[id]
  const samples: Sample[] = []
  const runIds = new Set<unknown>()
  const excluded = new Set<string>()
  let discarded = 0
  for (const run of runs) {
    const defects = conditionDefects(run, commit)
    const sample = isFields(run['metrics']) ? scenario.read(run['metrics']) : undefined
    if (sample === undefined) defects.push('測定値が欠けているか、測定の条件を満たさない')
    if (defects.length > 0 || sample === undefined) {
      discarded++
      for (const defect of defects) excluded.add(defect)
      continue
    }
    samples.push(sample)
    runIds.add(run['runId'])
  }
  // Exactly five, so that no one picks the best five of more.
  const summary = samples.length === RUNS && runIds.size === RUNS
    ? summarize(samples.map((sample) => sample.value), scenario.limit, 'max')
    : undefined
  if (summary === undefined || summary.verdict === 'unmeasurable') {
    const why = discarded > 0 ? `。除外 ${String(discarded)} 回: ${[...excluded].join('、')}` : ''
    return { verdict: 'unmeasurable', reason: `${id}: 条件を満たす ${String(RUNS)} 回がそろわない（使える記録 ${String(samples.length)} 回）${why}` }
  }
  if (summary.verdict === 'fail' || samples.some((sample) => sample.violated)) {
    return { verdict: 'fail', reason: `${id}: 基準を満たさない` }
  }
  return { verdict: 'pass' }
}

const runsOf = (records: unknown): Fields[] => {
  if (!isFields(records) || records['schema'] !== 't0/v1' || !Array.isArray(records['runs'])) {
    throw new Error('T0 records must be { "schema": "t0/v1", "runs": [...] }')
  }
  return (records['runs'] as unknown[]).map((run, index) => {
    if (!isFields(run) || typeof run['scenario'] !== 'string' || !Object.hasOwn(SCENARIOS, run['scenario'])) {
      throw new Error(`T0 run ${String(index)} names no known scenario (${Object.keys(SCENARIOS).join(', ')})`)
    }
    return run
  })
}

/** Verdicts for the T0 cases the records speak to; a case with no run of its scenarios is absent. */
export const judgeT0 = ({ commit, records }: T0Input): ReadonlyMap<string, T0Result> => {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('T0 records need the full commit being aggregated')
  const runs = runsOf(records)
  const results = new Map<string, T0Result>()
  for (const [caseId, rule] of Object.entries(T0_CASES)) {
    if ('noCriterion' in rule) {
      results.set(caseId, { verdict: 'unmeasurable', reason: rule.noCriterion })
      continue
    }
    if (!runs.some((run) => rule.some((id) => run['scenario'] === id))) continue
    const parts = rule.map((id) => judgeScenario(id, runs.filter((run) => run['scenario'] === id), commit))
    // A scenario that failed on five conforming runs stays a failure whatever the others lack.
    const verdict = parts.some((part) => part.verdict === 'fail') ? 'fail'
      : parts.some((part) => part.verdict === 'unmeasurable') ? 'unmeasurable'
      : 'pass'
    const reason = parts.flatMap((part) => part.reason ?? []).join('; ')
    results.set(caseId, reason === '' ? { verdict } : { verdict, reason })
  }
  return results
}
