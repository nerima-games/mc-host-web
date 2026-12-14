import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { CATALOG_STREAMS, type CatalogFile, loadCatalog } from '../../e2e/catalog/cases/generate.ts'
import { type CaseResult, type CaseVerdict, oneVerdictEach, triage } from '../../e2e/catalog/triage.ts'

type Annotation = { type: string; description?: string }
type Attempt = { status: string }
type Test = { status: string; results: Attempt[]; annotations?: Annotation[] }
type Spec = { tags?: string[]; tests: Test[] }
type Suite = { specs?: Spec[]; suites?: Suite[] }
type Report = { suites: Suite[] }

export type CatalogCheck = {
  id: string; title: string; group: 'catalog'; owner: string; verdict: 'pass' | 'fail' | 'missing'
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

/** One verdict per case: a case no test reached is `not-run`, never silently a pass. */
export const caseResults = (reports: readonly Report[], catalog: Pick<CatalogFile, 'cases'> = loadCatalog()): readonly CaseResult[] => {
  const outcomes = outcomesOf(reports)
  const known = new Set(catalog.cases.map((item) => item.id))
  const stray = [...outcomes.keys()].filter((id) => !known.has(id))
  if (stray.length > 0) throw new Error(`@catalog tags name no catalog case: ${stray.join(', ')}`)
  return catalog.cases.map((item): CaseResult => {
    const outcome = outcomes.get(item.id)
    const verdict: CaseVerdict = outcome === undefined ? 'not-run'
      : outcome.failed > 0 ? 'fail'
      : outcome.notRun > 0 || outcome.passed === 0 ? 'not-run'
      : 'pass'
    return { id: item.id, stream: item.stream, verdict }
  })
}

/** The 20 `catalog/*` checks: fail beats missing beats pass, and the reason counts every verdict. */
export const catalogChecks = (reports: readonly Report[], measuredAt: string, catalog: Pick<CatalogFile, 'cases'> = loadCatalog()): CatalogCheck[] => {
  const results = caseResults(reports, catalog)
  const problems = oneVerdictEach(catalog.cases, results)
  if (problems.length > 0) throw new Error(`catalog verdicts are not one per case: ${problems.join('; ')}`)
  return triage(results, CATALOG_STREAMS).map((row): CatalogCheck => {
    const check: CatalogCheck = {
      id: `catalog/${row.stream}`,
      title: `検証カタログ ${row.stream}`,
      group: 'catalog',
      owner: 'mc-host-web',
      verdict: row.fail > 0 ? 'fail' : row.notRun > 0 ? 'missing' : 'pass',
      evidence: [],
      testRef: { file: 'e2e/catalog/cases/cases.json', line: 1 },
      measuredAt,
      value: row.pass,
      threshold: `全 ${String(row.cases)} ケース`,
      unit: 'ケース',
    }
    if (row.pass !== row.cases) {
      check.reason = `pass ${String(row.pass)} / fail ${String(row.fail)} / not-run ${String(row.notRun)}` +
        (row.failing.length > 0 ? `。fail: ${row.failing.join(', ')}` : '')
    }
    return check
  })
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2)
  if (files.length === 0) throw new Error('Usage: catalog-to-status.ts <report...>')
  const reports = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as Report)
  const catalog = loadCatalog()
  const results = caseResults(reports, catalog)
  for (const result of results) console.log(`${result.stream}\t${result.id}\t${result.verdict}`)
  for (const row of triage(results, CATALOG_STREAMS)) {
    console.log(`# ${row.stream}: ${String(row.cases)} cases, pass ${String(row.pass)}, fail ${String(row.fail)}, not-run ${String(row.notRun)}`)
  }
  const problems = oneVerdictEach(catalog.cases, results)
  console.log(`# cases ${String(catalog.cases.length)}, verdicts ${String(results.length)}, checks ${String(catalogChecks(reports, new Date().toISOString(), catalog).length)}, one verdict each: ${String(problems.length === 0)}`)
  if (problems.length > 0) process.exit(1)
}
