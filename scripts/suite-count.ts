import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

type AssertionResult = { readonly status: string }
type VitestFile = { readonly name: string; readonly assertionResults: ReadonlyArray<AssertionResult> }
type VitestReport = { readonly testResults: ReadonlyArray<VitestFile> }
type PlaywrightTest = { readonly status: string; readonly results: ReadonlyArray<{ readonly status: string }> }
type PlaywrightSpec = { readonly tests: ReadonlyArray<PlaywrightTest> }
type PlaywrightSuite = { readonly specs?: ReadonlyArray<PlaywrightSpec>; readonly suites?: ReadonlyArray<PlaywrightSuite> }
type PlaywrightReport = { readonly suites: ReadonlyArray<PlaywrightSuite> }
type CountCheck = {
  readonly id: string
  readonly title: string
  readonly group: 'ci'
  readonly owner: 'mc-host-web'
  readonly verdict: 'pass'
  readonly value: number
  readonly unit: 'tests' | 'files'
  readonly evidence: ReadonlyArray<never>
  readonly testRef: { readonly file: string }
  readonly measuredAt: string
}

export const checksFromReport = (report: VitestReport, measuredAt: string): ReadonlyArray<CountCheck> => {
  const unitFiles = report.testResults.filter((file) => {
    const name = file.name.replaceAll('\\', '/')
    return !name.split('/').some((segment, index, segments) => segment === 'test' && segments[index + 1] === 'e2e')
  })
  const tests = unitFiles.flatMap((file) => file.assertionResults)
  const passed = tests.filter((test) => test.status === 'passed').length
  if (unitFiles.length === 0 || unitFiles.some((file) => file.assertionResults.length === 0) || passed === 0) return []

  const base = {
    group: 'ci',
    owner: 'mc-host-web',
    verdict: 'pass',
    evidence: [],
    testRef: { file: 'test/suite-count.test.ts' },
    measuredAt,
  } as const
  return [
    { ...base, id: 'ci/count/tests/mc-host-web', title: 'Unit tests passed', value: passed, unit: 'tests' },
    { ...base, id: 'ci/count/files/mc-host-web', title: 'Unit test files', value: unitFiles.length, unit: 'files' },
  ]
}

const allSpecs = (suite: PlaywrightSuite): ReadonlyArray<PlaywrightSpec> => [
  ...(suite.specs ?? []),
  ...(suite.suites ?? []).flatMap(allSpecs),
]

export const e2eCheckFromReports = (reports: ReadonlyArray<PlaywrightReport>, measuredAt: string): ReadonlyArray<CountCheck> => {
  const tests = reports.flatMap((report) => report.suites.flatMap(allSpecs)).flatMap((spec) => spec.tests)
  const passed = tests.filter((test) =>
    test.status === 'expected' && test.results.length > 0 && test.results.every((result) => result.status === 'passed'),
  ).length
  if (passed === 0) return []
  return [{
    id: 'ci/count/e2e/mc-host-web',
    title: 'E2E tests passed',
    group: 'ci',
    owner: 'mc-host-web',
    verdict: 'pass',
    value: passed,
    unit: 'tests',
    evidence: [],
    testRef: { file: 'e2e' },
    measuredAt,
  }]
}

export const appendCountChecks = (
  existing: ReadonlyArray<unknown>,
  unitChecks: ReadonlyArray<CountCheck>,
  reports: ReadonlyArray<PlaywrightReport>,
  measuredAt: string,
): ReadonlyArray<unknown> => [
  ...existing,
  ...unitChecks,
  ...e2eCheckFromReports(reports, measuredAt),
]

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2)
  if (mode === 'unit') {
    const [reportPath] = args
    if (reportPath === undefined) throw new Error('Usage: suite-count.ts unit <vitest-report.json>')
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as VitestReport
    process.stdout.write(`status_checks=${JSON.stringify(checksFromReport(report, new Date().toISOString()))}\n`)
  } else if (mode === 'append') {
    const [statusPath, unitChecksJson, ...reportPaths] = args
    if (statusPath === undefined || unitChecksJson === undefined || reportPaths.length === 0) {
      throw new Error('Usage: suite-count.ts append <status-checks.json> <unit-checks-json> <playwright-report.json...>')
    }
    const existing: unknown = JSON.parse(readFileSync(statusPath, 'utf8'))
    const unitChecks: unknown = JSON.parse(unitChecksJson)
    if (!Array.isArray(existing) || !Array.isArray(unitChecks)) throw new Error('status checks must be JSON arrays')
    const reports = reportPaths.map((path) => JSON.parse(readFileSync(path, 'utf8')) as PlaywrightReport)
    const checks = appendCountChecks(existing, unitChecks as ReadonlyArray<CountCheck>, reports, new Date().toISOString())
    writeFileSync(statusPath, `${JSON.stringify(checks, null, 2)}\n`)
  } else {
    throw new Error('Usage: suite-count.ts <unit|append> ...')
  }
}
