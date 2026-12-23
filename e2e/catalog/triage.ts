import type { CatalogCase } from './cases/generate.ts'

export type CaseVerdict = 'pass' | 'fail' | 'not-run' | 'unmeasurable' | 'out-of-yardstick'
export type CaseResult = { readonly id: string; readonly stream: string; readonly verdict: CaseVerdict; readonly reason?: string }
export type StreamTriage = {
  readonly stream: string
  /** Cases in scope: the denominator, which `outOfYardstick` is not part of. */
  readonly cases: number
  readonly pass: number
  readonly fail: number
  readonly notRun: number
  readonly unmeasurable: number
  readonly failing: readonly string[]
  readonly outOfYardstick: readonly string[]
}

/** What a stream's cases came to, so a failing case goes to a fix and a not-run case to an executor. */
export const triage = (results: readonly CaseResult[], streams: readonly string[]): readonly StreamTriage[] =>
  streams.map((stream) => {
    const own = results.filter((result) => result.stream === stream)
    const count = (verdict: CaseVerdict): number => own.filter((result) => result.verdict === verdict).length
    const ids = (verdict: CaseVerdict): string[] => own.filter((result) => result.verdict === verdict).map((result) => result.id)
    return {
      stream,
      cases: own.length - count('out-of-yardstick'),
      pass: count('pass'),
      fail: count('fail'),
      notRun: count('not-run'),
      unmeasurable: count('unmeasurable'),
      failing: ids('fail'),
      outOfYardstick: ids('out-of-yardstick'),
    }
  })

/** Empty when every catalog case has exactly one verdict and no verdict names another case. */
export const oneVerdictEach = (cases: readonly CatalogCase[], results: readonly CaseResult[]): readonly string[] => {
  const problems: string[] = []
  const counts = new Map<string, number>()
  for (const result of results) counts.set(result.id, (counts.get(result.id) ?? 0) + 1)
  for (const item of cases) {
    const count = counts.get(item.id) ?? 0
    if (count !== 1) problems.push(`${item.id} has ${String(count)} verdicts`)
  }
  const known = new Set(cases.map((item) => item.id))
  for (const id of counts.keys()) if (!known.has(id)) problems.push(`${id} is not a catalog case`)
  return problems
}
