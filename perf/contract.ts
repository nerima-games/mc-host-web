import type { Environment } from './environment'

export type RenderObservation = {
  readonly columns: Readonly<Record<string, 'pending' | 'uploaded' | 'empty'>>
  readonly submittedFrames: number
  readonly completedFrames: number
}

export type PerfConditions = {
  readonly fixedPose: 'set' | 'unset'
  readonly freezeAdaptive: 'set' | 'unset'
  readonly teleport: 'set' | 'unset'
  readonly realInput: 'set' | 'unset'
}

export type Run = {
  readonly id: 'R1' | 'R2' | 'R3' | 'R4' | 'R5'
  readonly commit: string
  readonly runId: string
  readonly measuredAt: number
  readonly value: number
  readonly gpu: 'unverified' | 'verified'
  readonly scenario: 'unverified' | 'verified'
  readonly servedBuildVerified: boolean
  readonly environment: Environment
  readonly conditions: PerfConditions
  readonly valid: boolean
}

export const classifyRun = (run: Run): 'invalid' | 'reference' | 'eligible' => {
  if (!run.valid) return 'invalid'
  if (run.environment.backend !== 'metal' || run.gpu !== 'verified' || run.scenario !== 'verified' || !run.servedBuildVerified
    || (['fixedPose', 'freezeAdaptive', 'teleport', 'realInput'] as const).some(key => run.conditions[key] !== 'set')) return 'reference'
  return 'eligible'
}

export const frameMetrics = (timestamps: ReadonlyArray<number>): { fps: number; p99: number } | undefined => {
  if (timestamps.length < 2 || timestamps.some(value => !Number.isFinite(value))) return undefined
  const intervals = timestamps.slice(1).map((value, index) => value - timestamps[index]!)
  if (intervals.some(value => value < 0) || intervals.every(value => value === 0)) return undefined
  const sorted = [...intervals].sort((a, b) => a - b)
  return { fps: 1000 * intervals.length / intervals.reduce((sum, value) => sum + value, 0), p99: sorted[Math.ceil(sorted.length * 0.99) - 1]! }
}

const median = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export const heapRatio = (before: ReadonlyArray<number>, after: ReadonlyArray<number>): number | undefined => {
  if (before.length !== 60 || after.length !== 60 || [...before, ...after].some(value => !Number.isFinite(value) || value <= 0)) return undefined
  return median(after) / median(before)
}

export const summarize = (values: ReadonlyArray<number>, threshold: number, direction: 'min' | 'max'): { verdict: 'pass' | 'fail' | 'unmeasurable'; value?: number } => {
  if (values.length !== 5 || values.some(value => !Number.isFinite(value) || value <= 0)) return { verdict: 'unmeasurable' }
  const value = median(values)
  const worst = direction === 'min' ? Math.min(...values) : Math.max(...values)
  const failed = direction === 'min' ? value < threshold || worst < threshold * 0.9 : value > threshold || worst > threshold * 1.1
  return { verdict: failed ? 'fail' : 'pass', value }
}

export type PowerEvent = { readonly at: number; readonly kind: 'sleep' | 'wake' }
export const sleepOverlap = (events: ReadonlyArray<PowerEvent>, start: number, end: number): boolean | undefined => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || events.some(event => !Number.isFinite(event.at))) return undefined
  let asleep: boolean | undefined
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    if (event.at > end) break
    if (event.at >= start && (asleep === true || event.kind === 'sleep')) return true
    if (event.at >= start && asleep === undefined) continue
    asleep = event.kind === 'sleep'
  }
  return asleep === undefined ? undefined : asleep
}

const definitions = [
  { id: 'R1', title: '描画距離5のフレームレート', unit: 'fps', threshold: '≥ 65 fps' },
  { id: 'R2', title: '描画距離8のフレームレート', unit: 'fps', threshold: '≥ 41.7 fps' },
  { id: 'R3', title: 'フレーム時間 p99', unit: 'ms', threshold: '≤ 50 ms' },
  { id: 'R4', title: '移動後の描画完了時間', unit: 's', threshold: '≤ 5 s' },
  { id: 'R5', title: '2時間後のヒープ比', unit: '倍', threshold: '≤ 1.5 倍' },
] as const

export const checks = ({ runs, now, commit }: { readonly runs: ReadonlyArray<Run>; readonly now: number; readonly commit: string }): ReadonlyArray<{ readonly id: string; readonly title: string; readonly group: 'perf'; readonly owner: string; readonly verdict: 'missing' | 'unmeasurable' | 'pass' | 'fail'; readonly value?: number; readonly unit: string; readonly threshold: string; readonly reason: string; readonly evidence: ReadonlyArray<{ readonly kind: 'json'; readonly path: string }>; readonly testRef: { readonly file: string }; readonly measuredAt: string }> => definitions.map(definition => {
  const matches = runs.filter(run => run.id === definition.id)
  const eligible = matches.filter(run => classifyRun(run) === 'eligible' && run.commit === commit && run.measuredAt <= now && now - run.measuredAt <= 48 * 60 * 60 * 1000)
  const threshold = definition.id === 'R1' ? 65 : definition.id === 'R2' ? 41.7 : undefined
  const summary = threshold !== undefined && eligible.length === 5 && eligible.every(run => run.runId.length > 0) && new Set(eligible.map(run => run.runId)).size === 5
    ? summarize(eligible.map(run => run.value), threshold, 'min')
    : { verdict: 'unmeasurable' as const, value: undefined }
  return {
    ...definition, id: `perf/${definition.id}`, group: 'perf', owner: 'mc-host-web',
    verdict: matches.length === 0 ? 'missing' : summary.verdict,
    ...(summary.value === undefined ? {} : { value: summary.value }),
    reason: definition.id === 'R4' || definition.id === 'R5' ? '操作経路なし。未実施。' : matches.length === 0 ? '測定結果がありません。' : summary.verdict === 'unmeasurable' ? '必要な条件を満たす5回の測定がありません。' : '必要な条件を満たす5回の測定。',
    evidence: matches.length === 0 ? [] : [{ kind: 'json', path: `${definition.id}.json` }],
    testRef: { file: 'test/perf-contract.test.ts' }, measuredAt: new Date(now).toISOString(),
  }
})
