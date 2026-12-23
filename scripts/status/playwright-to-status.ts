import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { catalogChecks } from './catalog-to-status.ts'

type Annotation = { type: string; description?: string }
type Attempt = { status: string; annotations?: Annotation[] }
type Test = { status: string; results: Attempt[]; annotations?: Annotation[] }
type Spec = { title: string; file: string; line: number; tags?: string[]; tests: Test[] }
type Suite = { specs?: Spec[]; suites?: Suite[] }
type Report = { suites: Suite[] }
type Step = { id: string; title: string; atMs: number; durationMs: number; verdict: 'pass' | 'fail' }
type Check = {
  id: string; title: string; group: string; owner: string; verdict: 'pass' | 'fail' | 'missing' | 'unmeasurable'
  evidence: never[]; testRef: { file: string; line: number }; measuredAt: string
  reason?: string; value?: string | number; threshold?: string; unit?: string; steps?: Step[]
}
type Entry = { spec: Spec; test: Test }

const collect = (suite: Suite): Spec[] => [
  ...(suite.specs ?? []),
  ...(suite.suites ?? []).flatMap(collect),
]

const checkId = (tag: string): string | undefined => {
  const match = /^(ux|journey|catalog|ledger|audit|audio):([A-Za-z0-9](?:[A-Za-z0-9/-]|(?<=\d)\.(?=\d))*)$/.exec(tag)
  if (match === null) return undefined
  const group = match[1]!
  let id = match[2]!
  if (group === 'journey' && /^J\d+$/.test(id)) id = `J${Number(id.slice(1))}`
  return `${group}/${id}`
}

const annotations = (test: Test): Annotation[] =>
  test.results.at(-1)?.annotations ?? test.annotations ?? []

const stepsOf = (raw: string): { steps: Step[]; skipped: string[] } => {
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data)) throw new Error('steps must be an array')
  let atMs = 0
  const steps: Step[] = []
  const skipped: string[] = []
  for (const item of data as unknown[]) {
    if (typeof item !== 'object' || item === null) throw new Error('invalid step')
    const row = item as Record<string, unknown>
    if (typeof row['name'] !== 'string' || row['name'].length === 0 ||
        typeof row['ms'] !== 'number' || !Number.isFinite(row['ms']) || row['ms'] < 0 ||
        (row['result'] !== 'pass' && row['result'] !== 'fail' && row['result'] !== 'skip')) {
      throw new Error('invalid step')
    }
    if (row['result'] === 'skip') skipped.push(row['name'])
    else steps.push({ id: String(steps.length + 1), title: row['name'], atMs, durationMs: row['ms'], verdict: row['result'] })
    atMs += row['ms']
  }
  return { steps, skipped }
}

export const convert = (reports: Report[], workflow: 'ci' | 'nightly' | 'release', measuredAt: string): Check[] => {
  const grouped = new Map<string, Entry[]>()
  for (const report of reports) for (const spec of report.suites.flatMap(collect)) {
    for (const tag of new Set(spec.tags ?? [])) {
      const id = checkId(tag)
      if (id === undefined || id.startsWith('catalog/') ||
          (id.startsWith('audio/') && (workflow !== 'nightly' || !id.startsWith('audio/recording/'))) ||
          (id.startsWith('audit/') && workflow !== 'ci') ||
          (id === 'journey/full' && workflow !== 'release')) continue
      const entries = grouped.get(id) ?? []
      entries.push(...spec.tests.map((test) => ({ spec, test })))
      grouped.set(id, entries)
    }
  }
  const checks = [...grouped].filter(([, entries]) => entries.length > 0).map(([id, entries]): Check => {
    let failed = 0
    let missing = 0
    const reasons: string[] = []
    const steps: Step[] = []
    let badSteps = false
    let value: string | number | undefined
    let threshold: string | undefined
    let unit: string | undefined
    for (const { test } of entries) {
      const notes = annotations(test)
      const missingNote = notes.find((note) => note.type === 'status-missing')
      const wasSkipped = test.status === 'skipped' || test.results.length === 0 ||
        test.results.every((result) => result.status === 'skipped')
      const wasFailed = !wasSkipped && (test.status !== 'expected' ||
        test.results.some((result) => result.status !== 'passed'))
      if (wasFailed) failed++
      if (missingNote !== undefined || wasSkipped) {
        missing++
        if (missingNote?.description) reasons.push(missingNote.description)
      }
      for (const note of notes) {
        if (note.description === undefined) continue
        if (note.type === 'status-value') {
          const numeric = Number(note.description)
          value = note.description.trim() !== '' && Number.isFinite(numeric) ? numeric : note.description
        } else if (note.type === 'status-threshold') threshold = note.description
        else if (note.type === 'status-unit') unit = note.description
        else if (note.type === 'status-steps') {
          try {
            const parsed = stepsOf(note.description)
            steps.push(...parsed.steps)
            if (parsed.skipped.length) reasons.push(`skip した step: ${parsed.skipped.length} 件 (${parsed.skipped.join(', ')})`)
          } catch {
            badSteps = true
          }
        }
      }
    }
    if (missing) reasons.push(`skip・未実行: ${missing} 件`)
    if (badSteps) reasons.push('steps を読めなかった')
    const first = entries[0]!.spec
    const check: Check = {
      id, title: first.title, group: id.split('/')[0]!, owner: 'mc-host-web',
      verdict: failed > 0 ? 'fail' : missing > 0 ? 'missing' : 'pass',
      evidence: [], testRef: { file: `e2e/${first.file}`, line: first.line }, measuredAt,
    }
    if (reasons.length) check.reason = reasons.join('; ')
    if (value !== undefined) check.value = value
    if (threshold !== undefined) check.threshold = threshold
    if (unit !== undefined) check.unit = unit
    if (steps.length || badSteps) check.steps = badSteps ? [] : steps
    return check
  })
  // `catalog/*` is rolled up from the catalog's own case set, not from the tagged specs alone.
  return workflow === 'nightly' ? [...checks, ...catalogChecks(reports, measuredAt)] : checks
}

export type QaFailure = { id: string; file: string; line: number; title: string; reason: string }
export type QaCount =
  | { kind: 'counted'; total: number; unmeasured: string[] }
  | { kind: 'no-targets' }
  | { kind: 'invalid'; failures: QaFailure[] }

// A passed tagged test must carry a valid count; a failed or skipped one may lack it,
// and its ID is then reported as unmeasured.
export const qaStateChanges = (reports: Report[]): QaCount => {
  let total = 0
  let tagged = false
  const unmeasured: string[] = []
  const failures: QaFailure[] = []
  for (const report of reports) for (const spec of report.suites.flatMap(collect)) {
    const ids = (spec.tags ?? []).map(checkId).filter((id): id is string => id !== undefined)
    if (ids.length === 0) continue
    const fail = (reason: string): void => {
      failures.push({ id: ids.join(', '), file: `e2e/${spec.file}`, line: spec.line, title: spec.title, reason })
    }
    for (const test of spec.tests) {
      tagged = true
      const raw = annotations(test).filter((note) => note.type === 'qa-state-changes').at(-1)?.description
      if (raw === undefined) {
        if (test.status === 'expected' && test.results.every((result) => result.status === 'passed')) fail('qa-state-changes 注記が無い')
        else unmeasured.push(...ids)
        continue
      }
      if (!/^[0-9]+$/.test(raw)) {
        fail(`qa-state-changes の値が数ではない: ${raw}`)
        continue
      }
      const count = Number(raw)
      if (!Number.isSafeInteger(count) || !Number.isSafeInteger(total + count)) {
        fail(`qa-state-changes の値が桁あふれ: ${raw}`)
        continue
      }
      total += count
    }
  }
  if (failures.length > 0) return { kind: 'invalid', failures }
  return tagged ? { kind: 'counted', total, unmeasured } : { kind: 'no-targets' }
}

const annotate = (failures: QaFailure[]): void => {
  for (const failure of failures) {
    const message = `${failure.id} ${failure.title}: ${failure.reason}`
      .replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    console.log(`::error file=${failure.file},line=${failure.line}::${message}`)
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const readReports = (files: string[]): Report[] => files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as Report)
  const [workflow, output, ...files] = argv
  if (workflow === 'check') {
    // Only the QA counts are judged here; a run with no tagged test passes.
    if (argv.length < 2) throw new Error('Usage: playwright-to-status.ts check <report...>')
    const qa = qaStateChanges(readReports(argv.slice(1)))
    if (qa.kind === 'invalid') {
      annotate(qa.failures)
      process.exitCode = 1
    }
  } else {
    if ((workflow !== 'ci' && workflow !== 'nightly' && workflow !== 'release') || output === undefined || files.length === 0) {
      throw new Error('Usage: playwright-to-status.ts <ci|nightly|release> <output> <report...> | check <report...>')
    }
    const reports = readReports(files)
    const qa = qaStateChanges(reports)
    if (qa.kind === 'invalid') {
      annotate(qa.failures)
      process.exitCode = 1
    } else if (qa.kind === 'no-targets') {
      // A nightly run with no tagged test is an empty run and publishes no checks.
      if (workflow === 'nightly') {
        writeFileSync(output, '[]')
        writeFileSync(`${output}.qa`, '0')
      } else {
        console.log(`::error::No test carries a status check tag in the ${workflow} reports; status was not published`)
        process.exitCode = 1
      }
    } else {
      if (qa.unmeasured.length > 0) console.log(`::notice::QA count unavailable for: ${[...new Set(qa.unmeasured)].join(', ')}`)
      writeFileSync(output, JSON.stringify(convert(reports, workflow, new Date().toISOString()), null, 2))
      writeFileSync(`${output}.qa`, String(qa.total))
    }
  }
}
