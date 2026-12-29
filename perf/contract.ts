import { type Direction, movementVerdict } from './readiness.ts'
import { loadExceeded, validLoad } from './load.ts'
import type { ChunkUploadState } from '@nerima-games/mc-render'
import type { Environment } from './environment'
import { validPower } from './power.ts'

const ZERO = 0
const ONE = 1
const TWO = 2
const FIVE = 5
const EIGHT = 8
const SIXTY = 60
const R5_THRESHOLD = 1.5
const MILLISECONDS = 1000
const P99 = 0.99
const LOWER_WORST = 0.9
const UPPER_WORST = 1.1
const MAX_AGE_HOURS = 48
export const MAX_AGE: number = MAX_AGE_HOURS * SIXTY * SIXTY * MILLISECONDS
const R1_THRESHOLD = 65
const R2_THRESHOLD = 41.7
const R3_THRESHOLD = 50

export type RenderObservation = {
  readonly columns: Readonly<Record<string, ChunkUploadState>>
}

export type PerfConditions = {
  readonly fixedPose: 'set' | 'unset'
  readonly freezeAdaptive: 'set' | 'unset'
  readonly teleport: 'set' | 'unset'
  readonly realInput: 'set' | 'unset'
}

export type Run = {
  readonly id: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6'
  readonly distance?: typeof FIVE | typeof EIGHT
  readonly commit: string
  readonly runId: string
  readonly measuredAt: number
  readonly value: number
  /** Errors, crashes and corrupt saves seen during a soak; only R5 and R6 have them. */
  readonly observedFailures?: number
  /** Seconds per direction; only R4 has them, and `value` is the slowest. */
  readonly movement?: Readonly<Record<Direction, number>>
  readonly gpu: 'unverified' | 'verified'
  readonly scenario: 'unverified' | 'verified'
  readonly servedBuildVerified: boolean
  readonly environment: Environment
  readonly conditions: PerfConditions
  readonly valid: boolean
  readonly load?: unknown
  readonly power?: unknown
}

export const classifyRun = (run: Run): 'invalid' | 'reference' | 'eligible' => {
  if (!run.valid || !validLoad(run.load) || !validPower(run.power, run.load)) { return 'invalid' }
  if (run.environment.backend !== 'metal' || run.gpu !== 'verified' || run.scenario !== 'verified' || !run.servedBuildVerified
    || (['fixedPose', 'freezeAdaptive', 'teleport', 'realInput'] as const).some(key => run.conditions[key] !== 'set')) { return 'reference' }
  return 'eligible'
}

/**
 * Whether a run takes part in a verdict. A run that saw a failure takes part
 * whatever its conditions and scenario say, because leaving it out would let the
 * sound runs pass alone; it still has to come from the real target.
 */
export const countsTowardsVerdict = (run: Run): boolean => {
  const classification = classifyRun(run)
  if (classification === 'eligible') { return true }
  if (classification === 'invalid' && run.id !== 'R6') { return false }
  if (loadExceeded(run.load) || (typeof run.power === 'object' && run.power !== null && 'overlap' in run.power && run.power.overlap === true)) { return false }
  return (run.observedFailures ?? ZERO) > ZERO && run.environment.backend === 'metal' && run.gpu === 'verified' && run.servedBuildVerified
}

const missingEvidence = (run: Run): boolean => !loadExceeded(run.load)
  && !(typeof run.power === 'object' && run.power !== null && 'overlap' in run.power && run.power.overlap === true)
  && (!validLoad(run.load) || !validPower(run.power, run.load))

export const frameMetrics = (timestamps: ReadonlyArray<number>): { fps: number; p99: number } | undefined => {
  if (timestamps.length < TWO || timestamps.some(value => !Number.isFinite(value))) { return }
  const intervals = timestamps.slice(ONE).map((value, index) => value - timestamps[index]!)
  if (intervals.some(value => value < ZERO) || intervals.every(value => value === ZERO)) { return }
  const sorted = [...intervals].sort((left, right) => left - right)
  return { fps: MILLISECONDS * intervals.length / intervals.reduce((sum, value) => sum + value, ZERO), p99: sorted[Math.ceil(sorted.length * P99) - ONE]! }
}

const median = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / TWO)
  if (sorted.length % TWO === ONE) { return sorted[middle]! }
  return (sorted[middle - ONE]! + sorted[middle]!) / TWO
}

export const heapRatio = (before: ReadonlyArray<number>, after: ReadonlyArray<number>): number | undefined => {
  if (before.length !== SIXTY || after.length !== SIXTY || [...before, ...after].some(value => !Number.isFinite(value) || value <= ZERO)) { return }
  return median(after) / median(before)
}

type Summary = { verdict: 'pass' | 'fail' | 'unmeasurable'; value?: number }
export const summarize = (values: ReadonlyArray<number>, threshold: number, direction: 'min' | 'max'): Summary => {
  if (values.length !== FIVE || values.some(value => !Number.isFinite(value) || value <= ZERO)) { return { verdict: 'unmeasurable' } }
  const value = median(values)
  if (direction === 'min' && (value < threshold || Math.min(...values) < threshold * LOWER_WORST)) { return { value, verdict: 'fail' } }
  if (direction === 'max' && (value > threshold || Math.max(...values) > threshold * UPPER_WORST)) { return { value, verdict: 'fail' } }
  return { value, verdict: 'pass' }
}

export type PowerEvent = { readonly at: number; readonly kind: 'sleep' | 'wake' }
const optionalBoolean = (value: boolean | null): boolean | undefined => {
  if (value !== null) { return value }
  return
}
const overlapEvents = (events: ReadonlyArray<PowerEvent>, start: number, end: number): boolean | undefined => {
  let asleep: boolean | null = null
  for (const event of [...events].sort((left, right) => left.at - right.at)) {
    if (event.at > end) { break }
    if (event.at >= start && (asleep === true || event.kind === 'sleep')) { return true }
    if (event.at < start || asleep !== null) { asleep = event.kind === 'sleep' }
  }
  return optionalBoolean(asleep)
}
export const sleepOverlap = (events: ReadonlyArray<PowerEvent>, start: number, end: number): boolean | undefined => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || events.some(event => !Number.isFinite(event.at))) { return }
  return overlapEvents(events, start, end)
}

const definitions = [
  { id: 'R1', threshold: '≥ 65 fps', title: '描画距離5のフレームレート', unit: 'fps' },
  { id: 'R2', threshold: '≥ 41.7 fps', title: '描画距離8のフレームレート', unit: 'fps' },
  { id: 'R3', threshold: '≤ 50 ms', title: 'フレーム時間 p99', unit: 'ms' },
  { id: 'R4', threshold: '≤ 5 s', title: '移動後の描画完了時間', unit: 's' },
  { id: 'R5', threshold: '≤ 1.5 倍', title: '2時間後のヒープ比', unit: '倍' },
  { id: 'R6', threshold: '= 0 件', title: 'エラー、クラッシュ、壊れた保存の数', unit: '件' },
] as const

const distinctRuns = (group: ReadonlyArray<Run>): boolean =>
  group.length === FIVE && group.every(run => run.runId) && new Set(group.map(run => run.runId)).size === FIVE

const aggregate = (group: ReadonlyArray<Run>, limit: number, direction: 'min' | 'max'): Summary => {
  if (!distinctRuns(group)) { return { verdict: 'unmeasurable' } }
  return summarize(group.map(run => run.value), limit, direction)
}

/** Both distances need their own five runs before either can decide. */
const summarizeDistances = (eligible: ReadonlyArray<Run>, judge: (group: ReadonlyArray<Run>) => Summary): Summary => {
  const groups = [FIVE, EIGHT].map(distance => judge(eligible.filter(run => run.distance === distance)))
  if (groups.some(group => group.verdict === 'unmeasurable')) { return { verdict: 'unmeasurable' } }
  const value = Math.max(...groups.map(group => group.value!))
  if (groups.some(group => group.verdict === 'fail')) { return { value, verdict: 'fail' } }
  return { value, verdict: 'pass' }
}

// Stricter than the median rule: every direction of all five runs has to be inside the limit.
const judgeMovement = (group: ReadonlyArray<Run>): Summary => {
  if (!distinctRuns(group)) { return { verdict: 'unmeasurable' } }
  const verdict = movementVerdict(group.map(run => run.movement ?? {}))
  if (verdict === 'unmeasurable') { return { verdict } }
  return { value: Math.max(...group.map(run => run.value)), verdict }
}

// One observed failure decides on its own: waiting for five runs would hide it.
const judgeFailures = (group: ReadonlyArray<Run>): Summary => {
  const value = group.reduce((sum, run) => sum + run.value, ZERO)
  if (value > ZERO) { return { value, verdict: 'fail' } }
  if (!distinctRuns(group)) { return { verdict: 'unmeasurable' } }
  return { value, verdict: 'pass' }
}

const exclusionReason = (matches: ReadonlyArray<Run>, now: number, commit: string): string => {
  const exclusions = []
  if (matches.some(run => !run.valid)) { exclusions.push('無効（電源ログまたは測定失敗）') }
  if (matches.some(run => classifyRun(run) === 'reference' && !countsTowardsVerdict(run))) { exclusions.push('参考値（条件未設定または GPU が Metal でない等）') }
  if (matches.some(run => run.commit !== commit)) { exclusions.push('別 commit') }
  if (matches.some(run => run.measuredAt > now || now - run.measuredAt > MAX_AGE)) { exclusions.push('48 時間超過または未来の測定') }
  return exclusions.join('、')
}

const JUDGES: Readonly<Record<Run['id'], (eligible: ReadonlyArray<Run>) => Summary>> = {
  R1: eligible => aggregate(eligible, R1_THRESHOLD, 'min'),
  R2: eligible => aggregate(eligible, R2_THRESHOLD, 'min'),
  R3: eligible => summarizeDistances(eligible, group => aggregate(group, R3_THRESHOLD, 'max')),
  R4: eligible => summarizeDistances(eligible, judgeMovement),
  R5: eligible => aggregate(eligible, R5_THRESHOLD, 'max'),
  R6: judgeFailures,
}

const reasonFor = (matches: ReadonlyArray<Run>, { summary, exclusions }: { summary: Summary; exclusions: string }): string => {
  if (!matches.length) { return '測定結果がありません。' }
  if (summary.verdict === 'unmeasurable') { return `件数不足。条件を満たす5回がありません。${exclusions}` }
  if (summary.verdict === 'fail') { return '基準を超えた。' }
  return '基準内。'
}

const r6Summary = (matches: ReadonlyArray<Run>, summary: Summary, { now, commit }: { now: number; commit: string }): Summary => {
  if (summary.verdict === 'pass' && matches.some(run => run.commit === commit && run.measuredAt <= now && now - run.measuredAt <= MAX_AGE && missingEvidence(run))) {
    return { verdict: 'unmeasurable' }
  }
  return summary
}

const judge = (id: Run['id'], eligible: ReadonlyArray<Run>, context: { matches: ReadonlyArray<Run>; now: number; commit: string }): Summary => {
  const summary = JUDGES[id](eligible)
  if (id === 'R6') { return r6Summary(context.matches, summary, context) }
  return summary
}

export const checks = ({ runs, now, commit }: { readonly runs: ReadonlyArray<Run>; readonly now: number; readonly commit: string }): ReadonlyArray<{ readonly id: string; readonly title: string; readonly group: 'perf'; readonly owner: string; readonly verdict: 'missing' | 'unmeasurable' | 'pass' | 'fail'; readonly value?: number; readonly unit: string; readonly threshold: string; readonly reason: string; readonly evidence: ReadonlyArray<{ readonly kind: 'json'; readonly path: string }>; readonly testRef: { readonly file: string }; readonly measuredAt: string }> => definitions.map(definition => {
  const matches = runs.filter(run => run.id === definition.id)
  const eligible = matches.filter(run => countsTowardsVerdict(run) && run.commit === commit && run.measuredAt <= now && now - run.measuredAt <= MAX_AGE)
  const summary = judge(definition.id, eligible, { commit, matches, now })
  const evidence: Array<{ kind: 'json'; path: string }> = []
  let verdict: 'missing' | Summary['verdict'] = 'missing'
  if (matches.length) {
    evidence.push({ kind: 'json', path: `${definition.id}.json` })
    ;({ verdict } = summary)
  }
  return {
    ...definition,
    evidence,
    group: 'perf',
    id: `perf/${definition.id}`,
    measuredAt: new Date(now).toISOString(),
    owner: 'mc-host-web',
    reason: reasonFor(matches, { exclusions: exclusionReason(matches, now, commit), summary }),
    testRef: { file: 'test/perf-contract.test.ts' },
    ...(typeof summary.value === 'number' && { value: summary.value }),
    verdict,
  }
})
