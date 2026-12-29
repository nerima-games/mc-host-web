/**
 * The T0 (operator's Mac) performance records the catalog aggregator accepts, as
 * `{ "schema": "t0/v1", "runs": [...] }`. Every run carries:
 *
 *   scenario, runId, commit, measuredAt, failure, machine, renderer, chromeArguments,
 *   viewport: { width, height }, load1: { before, peak, after }, load, power,
 *   conditions: { fixedPose, freezeAdaptive, teleport, realInput }, gpu, scenarioCheck,
 *   servedBuildVerified, renderDistance (P01, P02, P04), metrics
 *
 * `failure` is null for a run that finished, otherwise what went wrong (a crash, a
 * teleport or a save that never completed); such a run needs no metrics and fails the
 * case. `conditions`, `gpu`, `scenarioCheck` and `servedBuildVerified` mean what the
 * fields of `perf/contract.ts` mean. `measuredAt` is an ISO 8601 UTC time.
 * `load` contains the measured interval and time-stamped one- and five-minute load
 * samples. `power` records pmset coverage and sleep overlap for the same interval.
 * Missing, incomplete or out-of-range evidence makes the run invalid (§7.2).
 *
 * `metrics` per scenario (mc-compose docs/ux/80-performance.md §4.4, §6):
 *
 *   P01, P02   { p99Ms, longTasks, renderedColumns }    render distance 5, 8
 *   P04        { teleports: [{ ringMs, nearMs, falls }] } (four of them), at 5 and at 8
 *   P10        { durationMinutes, startHeapBytes: [60 samples], endHeapBytes: [60 samples] }
 *   save-quit  { saveAndQuitP95Ms, dirtyChunks }: from pressing Save and Quit to the title
 *              screen, in a world of at least 500 changed chunks. One run is one press, so
 *              the 95th percentile over the five runs is the slowest and every run has to
 *              meet the 3 s limit
 */
import { MAX_AGE, type Run, classifyRun, heapRatio, summarize } from '../../perf/contract.ts'
import { validLoad } from '../../perf/load.ts'
import { validPower } from '../../perf/power.ts'

export type T0Input = { readonly commit: string; readonly now: string; readonly records: unknown }
export type T0Result = {
  readonly verdict: 'pass' | 'fail' | 'unmeasurable'
  readonly reason?: string
  /** The oldest run a pass or fail rests on. */
  readonly measuredAt?: string
}

type Fields = Readonly<Record<string, unknown>>
/** `value` is judged against the scenario's limit over five runs; `violated` breaks a per-run condition. */
type Sample = { readonly value: number; readonly violated: boolean }
type Scenario = {
  readonly limit: number
  /** Each listed render distance needs its own five runs. */
  readonly distances?: readonly number[]
  readonly read: (metrics: Fields) => Sample | undefined
}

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

const steady = (distance: number): Scenario => ({
  limit: 50,
  distances: [distance],
  read: (metrics) => {
    const value = measure(metrics['p99Ms'])
    const longTasks = measure(metrics['longTasks'])
    // §1.1-3: a run that had not drawn every column of its render distance is not a measurement.
    if (value === undefined || longTasks === undefined || metrics['renderedColumns'] !== (2 * distance + 1) ** 2) return undefined
    return { value, violated: longTasks > 0 }
  },
})

type ScenarioId = 'P01' | 'P02' | 'P04' | 'P10' | 'save-quit'
type NoCriterion = { readonly noCriterion: string }

// §4.4: the limit and the number of changed chunks it is stated for.
const SAVE_QUIT_LIMIT_MS = 3000
const SAVE_QUIT_CHUNKS = 500

const SCENARIOS: Readonly<Record<ScenarioId, Scenario>> = {
  P01: steady(5),
  P02: steady(8),
  P04: {
    limit: 5000,
    distances: [5, 8],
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
    limit: SAVE_QUIT_LIMIT_MS,
    read: (metrics) => {
      const value = measure(metrics['saveAndQuitP95Ms'])
      const chunks = measure(metrics['dirtyChunks'])
      if (value === undefined || chunks === undefined || chunks < SAVE_QUIT_CHUNKS) return undefined
      return { value, violated: value > SAVE_QUIT_LIMIT_MS }
    },
  },
}

/**
 * The catalog cases judged on T0 and nowhere else: a shared CI runner's numbers
 * decide nothing (§2). A case without a documented pass value is never a pass.
 */
export const T0_CASES: Readonly<Record<string, readonly ScenarioId[] | NoCriterion>> = {
  't1/R-08': ['save-quit'],
  't1/W-02': ['P01', 'P02'],
  't1/W-03': ['P04'],
  't1/W-04': ['P10'],
  't1/W-05': { noCriterion: 'レッドストーンが多数のときの合格値が仕様に無い' },
  't1/W-06': { noCriterion: 'CPU を 4 倍遅くしたときの合格値が仕様に無い' },
  't1/Z-04': { noCriterion: 'Metal と SwiftShader の合格値が仕様に無い' },
}

const loadsOf = (run: Fields): (number | undefined)[] => {
  const load = isFields(run['load1']) ? run['load1'] : {}
  return [measure(load['before']), measure(load['peak']), measure(load['after'])]
}

/** Why a run says nothing either way: another build's, or a machine §1.1-6 and §7.2 rule out. */
const spoiled = (run: Fields, commit: string): string[] => {
  const why: string[] = []
  if (typeof run['commit'] === 'string' && /^[0-9a-f]{40}$/.test(run['commit']) && run['commit'] !== commit) why.push('集計する commit と違う')
  if (!validLoad(run['load'])) why.push('測定区間の負荷が欠落または基準外')
  else if (!validPower(run['power'], run['load'])) why.push('測定区間の電源ログが欠落または無効')
  if (loadsOf(run).some((value) => value === undefined)) why.push('負荷の 1 分平均が無い')
  if (loadsOf(run).some((value) => value !== undefined && value > MAX_LOAD)) why.push(`負荷の 1 分平均が ${String(MAX_LOAD)} 超`)
  if (isFields(run['power']) && run['power']['overlap'] === true) why.push('測定中にスリープした')
  return why
}

const failureOf = (run: Fields): string | undefined =>
  typeof run['failure'] === 'string' && run['failure'] !== '' ? run['failure'] : undefined

const timeOf = (run: Fields): number | undefined => {
  const value = run['measuredAt']
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value)) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

// The same eligibility the R1 to R5 checks use; load, power and renderer are judged here.
const eligible = (run: Fields): boolean => classifyRun({
  valid: true,
  environment: { backend: 'metal' },
  gpu: run['gpu'],
  scenario: run['scenarioCheck'],
  load: run['load'],
  power: run['power'],
  servedBuildVerified: run['servedBuildVerified'] === true,
  conditions: isFields(run['conditions']) ? run['conditions'] : {},
} as unknown as Run) === 'eligible'

/** What keeps a run that is neither spoiled nor failed from being a sample. */
const conditionDefects = (run: Fields, commit: string): string[] => {
  const viewport = isFields(run['viewport']) ? run['viewport'] : {}
  const flags = Array.isArray(run['chromeArguments']) ? run['chromeArguments'] : []
  const defects: string[] = []
  if (typeof run['runId'] !== 'string' || run['runId'] === '') defects.push('runId が無い')
  if (run['commit'] !== commit) defects.push('commit が無い')
  if (run['failure'] !== null) defects.push('run の成否の記録が無い')
  if (timeOf(run) === undefined) defects.push('測定時刻が無い')
  if (!eligible(run)) defects.push('測定条件 4 項目、GPU、シナリオ、配信した build のどれかが未設定か未検証')
  if (run['machine'] !== MACHINE) defects.push(`機種が ${MACHINE} でない`)
  if (typeof run['renderer'] !== 'string' || !RENDERER.test(run['renderer'])) defects.push('GPU が M4 Max の Metal でない')
  if (!CHROME_FLAGS.every((flag) => flags.includes(flag))) defects.push('垂直同期を外す起動フラグが無い')
  if (viewport['width'] !== 1280 || viewport['height'] !== 720) defects.push('画面が 1280×720 でない')
  if (loadsOf(run).some((value) => value === undefined)) defects.push('負荷の 1 分平均が無い')
  if (!isFields(run['power']) || run['power']['overlap'] !== false) defects.push('スリープの有無を確かめられない')
  return defects
}

/** A run that crashed or did not finish fails the case, however many others passed. */
const failureResult = (id: ScenarioId, runs: readonly Fields[], commit: string): T0Result | undefined => {
  const failed = runs.filter((run) => spoiled(run, commit).length === 0 && failureOf(run) !== undefined)
  if (failed.length === 0) return undefined
  return { verdict: 'fail', reason: `${id}: 失敗した run ${String(failed.length)} 回（${failed.map(failureOf).join('、')}）` }
}

const judgeScenario = (id: ScenarioId, runs: readonly Fields[], { commit, now }: T0Input): T0Result => {
  const failure = failureResult(id, runs, commit)
  if (failure !== undefined) return failure
  const scenario = SCENARIOS[id]
  const samples: (Sample & { readonly runId: unknown; readonly distance: unknown; readonly at: number })[] = []
  const excluded = new Set<string>()
  let discarded = 0
  let incomplete = false
  for (const run of runs) {
    let why = spoiled(run, commit)
    const at = timeOf(run)
    const age = at === undefined ? 0 : Date.parse(now) - at
    if (why.length === 0 && (age < 0 || age > MAX_AGE)) why = ['48 時間より古いか、未来の測定']
    if (why.length === 0) {
      why = conditionDefects(run, commit)
      if (scenario.distances !== undefined && !scenario.distances.includes(run['renderDistance'] as number)) why.push('描画距離が無いか違う')
      const sample = isFields(run['metrics']) ? scenario.read(run['metrics']) : undefined
      if (sample === undefined) why.push('測定値が欠けているか、測定の条件を満たさない')
      if (why.length === 0 && sample !== undefined) {
        samples.push({ ...sample, runId: run['runId'], distance: run['renderDistance'], at: at! })
        continue
      }
      // Only a spoiled run may be replaced: an incomplete one may be a run that went wrong.
      incomplete = true
    }
    discarded++
    for (const reason of why) excluded.add(reason)
  }
  const groups = scenario.distances === undefined
    ? [samples]
    : scenario.distances.map((distance) => samples.filter((sample) => sample.distance === distance))
  // Exactly five, so that no one picks the best five of more.
  const summaries = groups.map((group) =>
    group.length === RUNS && new Set(group.map((sample) => sample.runId)).size === RUNS
      ? summarize(group.map((sample) => sample.value), scenario.limit, 'max')
      : undefined)
  const oldest = samples.length === 0 ? undefined : new Date(Math.min(...samples.map((sample) => sample.at))).toISOString()
  if (summaries.some((summary) => summary?.verdict === 'fail') || samples.some((sample) => sample.violated)) {
    return { verdict: 'fail', reason: `${id}: 基準を満たさない`, measuredAt: oldest! }
  }
  if (incomplete || summaries.some((summary) => summary?.verdict !== 'pass')) {
    const usable = scenario.distances === undefined
      ? `${String(samples.length)} 回`
      : scenario.distances.map((distance, index) => `描画距離 ${String(distance)} で ${String(groups[index]!.length)} 回`).join('、')
    const why = discarded > 0 ? `。除外 ${String(discarded)} 回: ${[...excluded].join('、')}` : ''
    return { verdict: 'unmeasurable', reason: `${id}: 条件を満たす ${String(RUNS)} 回がそろわない（使える記録 ${usable}）${why}` }
  }
  return { verdict: 'pass', measuredAt: oldest! }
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
export const judgeT0 = (input: T0Input): ReadonlyMap<string, T0Result> => {
  const { commit, now, records } = input
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('T0 records need the full commit being aggregated')
  if (!Number.isFinite(Date.parse(now))) throw new Error('T0 records need the time of aggregation')
  const runs = runsOf(records)
  const of = (id: ScenarioId): Fields[] => runs.filter((run) => run['scenario'] === id)
  const results = new Map<string, T0Result>()
  for (const [caseId, rule] of Object.entries(T0_CASES)) {
    if ('noCriterion' in rule) {
      results.set(caseId, { verdict: 'unmeasurable', reason: rule.noCriterion })
      continue
    }
    if (!runs.some((run) => rule.some((id) => run['scenario'] === id))) continue
    const parts = rule.map((id) => judgeScenario(id, of(id), input))
    // A scenario that failed on five conforming runs stays a failure whatever the others lack.
    const verdict = parts.some((part) => part.verdict === 'fail') ? 'fail'
      : parts.some((part) => part.verdict === 'unmeasurable') ? 'unmeasurable'
      : 'pass'
    const reason = parts.flatMap((part) => part.reason ?? []).join('; ')
    const measuredAt = parts.flatMap((part) => part.measuredAt ?? []).sort()[0]
    results.set(caseId, { verdict, ...(reason !== '' && { reason }), ...(measuredAt !== undefined && { measuredAt }) })
  }
  return results
}
