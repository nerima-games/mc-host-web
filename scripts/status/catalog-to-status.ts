import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { CATALOG_STREAMS, type CatalogFile, loadCatalog } from '../../e2e/catalog/cases/generate.ts'
import { type CaseResult, type CaseVerdict, oneVerdictEach, triage } from '../../e2e/catalog/triage.ts'
import { OUT_OF_YARDSTICK } from '../../e2e/catalog/yardstick.ts'
import { type T0Input, T0_CASES, judgeT0 } from './t0-records.ts'

type Annotation = { type: string; description?: string }
type Attempt = { status: string }
type Test = { status: string; results: Attempt[]; annotations?: Annotation[] }
type Spec = { tags?: string[]; tests: Test[] }
type Suite = { specs?: Spec[]; suites?: Suite[] }
type Report = { suites: Suite[] }

export type CatalogCheck = {
  id: string; title: string; group: 'catalog'; owner: string; verdict: 'pass' | 'fail' | 'missing' | 'unmeasurable'
  evidence: never[]; testRef: { file: string; line: number }; measuredAt: string
  reason?: string; value: number; threshold: string; unit: string
}

type Outcome = { passed: number; failed: number; notRun: number }

const collect = (suite: Suite): Spec[] => [
  ...(suite.specs ?? []),
  ...(suite.suites ?? []).flatMap(collect),
]

const TAG = /^catalog:([A-Za-z0-9][A-Za-z0-9/-]*)$/

/** Per case id: how many tagged tests passed, failed, or did not run. A flaky test counts as failed, as in `convert`. */
const outcomesOf = (reports: readonly Report[]): Map<string, Outcome> => {
  const outcomes = new Map<string, Outcome>()
  for (const report of reports) for (const spec of report.suites.flatMap(collect)) {
    for (const tag of new Set(spec.tags ?? [])) {
      const id = TAG.exec(tag)?.[1]
      if (id === undefined) continue
      const outcome = outcomes.get(id) ?? { passed: 0, failed: 0, notRun: 0 }
      for (const test of spec.tests) {
        const skipped = test.status === 'skipped' || test.results.length === 0 ||
          test.results.every((result) => result.status === 'skipped')
        const failed = !skipped && (test.status !== 'expected' || test.results.some((result) => result.status !== 'passed'))
        if (failed) outcome.failed++
        else if (skipped) outcome.notRun++
        else outcome.passed++
      }
      outcomes.set(id, outcome)
    }
  }
  return outcomes
}

/**
 * One verdict per case: a case no test reached is `not-run`, never silently a pass.
 * A T0 case takes its verdict from the T0 records alone, whatever a tagged test did.
 */
export const caseResults = (reports: readonly Report[], catalog: Pick<CatalogFile, 'cases'> = loadCatalog(), t0?: T0Input): readonly CaseResult[] => {
  const outcomes = outcomesOf(reports)
  const measured = t0 === undefined ? undefined : judgeT0(t0)
  const known = new Set(catalog.cases.map((item) => item.id))
  const stray = [...outcomes.keys()].filter((id) => !known.has(id))
  if (stray.length > 0) throw new Error(`@catalog tags name no catalog case: ${stray.join(', ')}`)
  return catalog.cases.map((item): CaseResult => {
    if (Object.hasOwn(T0_CASES, item.id)) {
      return { id: item.id, stream: item.stream, ...(measured?.get(item.id) ?? { verdict: 'not-run' }) }
    }
    const outcome = outcomes.get(item.id)
    const verdict: CaseVerdict = OUT_OF_YARDSTICK.includes(item.id) ? 'out-of-yardstick'
      : outcome === undefined ? 'not-run'
      : outcome.failed > 0 ? 'fail'
      : outcome.notRun > 0 || outcome.passed === 0 ? 'not-run'
      : 'pass'
    return { id: item.id, stream: item.stream, verdict }
  })
}

/** The 20 `catalog/*` checks: fail beats missing beats unmeasurable beats pass, and the reason counts every verdict. */
export const catalogChecks = (reports: readonly Report[], measuredAt: string, catalog: Pick<CatalogFile, 'cases'> = loadCatalog(), t0?: T0Input): CatalogCheck[] => {
  const results = caseResults(reports, catalog, t0)
  const problems = oneVerdictEach(catalog.cases, results)
  if (problems.length > 0) throw new Error(`catalog verdicts are not one per case: ${problems.join('; ')}`)
  const t0Results = t0 === undefined ? undefined : judgeT0(t0)
  return triage(results, CATALOG_STREAMS).map((row): CatalogCheck => {
    // A stream is as old as its oldest T0 run, so that the site's 48-hour rule sees it.
    const dated = results.flatMap((result) => (result.stream === row.stream ? t0Results?.get(result.id)?.measuredAt ?? [] : []))
    const check: CatalogCheck = {
      id: `catalog/${row.stream}`,
      title: `検証カタログ ${row.stream}`,
      group: 'catalog',
      owner: 'mc-host-web',
      verdict: row.fail > 0 ? 'fail' : row.notRun > 0 ? 'missing' : row.unmeasurable > 0 ? 'unmeasurable' : 'pass',
      evidence: [],
      testRef: { file: 'e2e/catalog/cases/cases.json', line: 1 },
      measuredAt: [measuredAt, ...dated].sort((left, right) => Date.parse(left) - Date.parse(right))[0]!,
      value: row.pass,
      threshold: `全 ${String(row.cases)} ケース`,
      unit: 'ケース',
    }
    const reasons: string[] = []
    if (row.pass !== row.cases) {
      const unmeasured = results.filter((result) => result.stream === row.stream && result.verdict === 'unmeasurable')
      reasons.push(`pass ${String(row.pass)} / fail ${String(row.fail)} / not-run ${String(row.notRun)}` +
        (row.unmeasurable > 0 ? ` / 測れない ${String(row.unmeasurable)}` : '') +
        (row.failing.length > 0 ? `。fail: ${row.failing.join(', ')}` : '') +
        (unmeasured.length > 0 ? `。測れない: ${unmeasured.map((result) => `${result.id}（${result.reason!}）`).join(', ')}` : ''))
    }
    // Named even on a passing check: an excluded case is never silently part of a pass.
    if (row.outOfYardstick.length > 0) {
      reasons.push(`基準外 ${String(row.outOfYardstick.length)} 件（分母に含めない）: ${row.outOfYardstick.join(', ')}`)
    }
    if (reasons.length > 0) check.reason = reasons.join('。')
    return check
  })
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage = 'Usage: catalog-to-status.ts [--t0 <records.json> --commit <sha>] <report...>'
  const files: string[] = []
  const options = new Map<string, string>()
  const args = process.argv.slice(2)
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!arg.startsWith('--')) files.push(arg)
    else if ((arg === '--t0' || arg === '--commit') && args[index + 1] !== undefined) options.set(arg, args[++index]!)
    else throw new Error(usage)
  }
  const records = options.get('--t0')
  const commit = options.get('--commit')
  if (files.length === 0 || (records === undefined) !== (commit === undefined)) throw new Error(usage)
  const now = new Date().toISOString()
  const t0 = records === undefined || commit === undefined ? undefined : { commit, now, records: JSON.parse(readFileSync(records, 'utf8')) as unknown }
  const reports = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as Report)
  const catalog = loadCatalog()
  const results = caseResults(reports, catalog, t0)
  for (const result of results) console.log(`${result.stream}\t${result.id}\t${result.verdict}${result.reason === undefined ? '' : `\t${result.reason}`}`)
  for (const row of triage(results, CATALOG_STREAMS)) {
    console.log(`# ${row.stream}: ${String(row.cases)} cases, pass ${String(row.pass)}, fail ${String(row.fail)}, not-run ${String(row.notRun)}, unmeasurable ${String(row.unmeasurable)}, out-of-yardstick ${String(row.outOfYardstick.length)}${row.outOfYardstick.length > 0 ? ` (${row.outOfYardstick.join(', ')})` : ''}`)
  }
  const problems = oneVerdictEach(catalog.cases, results)
  console.log(`# cases ${String(catalog.cases.length)}, verdicts ${String(results.length)}, checks ${String(catalogChecks(reports, now, catalog, t0).length)}, one verdict each: ${String(problems.length === 0)}`)
  if (problems.length > 0) process.exit(1)
}
