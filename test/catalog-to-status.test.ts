import { describe, expect, it } from 'vitest'
import { CATALOG_STREAMS, type CatalogCase, loadCatalog } from '../e2e/catalog/cases/generate.ts'
import { oneVerdictEach } from '../e2e/catalog/triage.ts'
import { caseResults, catalogChecks } from '../scripts/status/catalog-to-status.ts'

const measuredAt = '2026-12-15T00:00:00Z'
const passed = { status: 'expected', results: [{ status: 'passed' }] }
const failed = { status: 'unexpected', results: [{ status: 'failed' }] }
const flaky = { status: 'flaky', results: [{ status: 'failed' }, { status: 'passed' }] }
const skipped = { status: 'skipped', results: [{ status: 'skipped' }] }
type Outcome = typeof passed | typeof failed | typeof flaky | typeof skipped
const report = (...specs: { tags: string[]; tests: Outcome[] }[]) => ({
  suites: [{ specs: specs.map((spec) => ({ title: 'spec', file: 'a.e2e.ts', line: 1, ...spec })) }],
})

// One case per check, so a check's verdict is that case's verdict.
const small = {
  cases: CATALOG_STREAMS.map((stream): CatalogCase => ({
    id: `t1/${stream}`, tier: 't1', ref: stream, title: stream, specs: [], stream,
  })),
}
const checkOf = (checks: ReturnType<typeof catalogChecks>, stream: string) => checks.find((check) => check.id === `catalog/${stream}`)

describe('catalog roll-up', () => {
  const catalog = loadCatalog()

  it('reports every case not-run, and every check missing, when no spec carries a case tag', () => {
    const results = caseResults([], catalog)
    expect(results).toHaveLength(catalog.cases.length)
    expect(results.filter((result) => result.verdict !== 'not-run').map((result) => [result.id, result.verdict]))
      .toEqual([['t1/G-10', 'out-of-yardstick'], ['t1/R-09', 'out-of-yardstick']])
    const checks = catalogChecks([], measuredAt, catalog)
    expect(checks.map((check) => check.id)).toEqual(CATALOG_STREAMS.map((stream) => `catalog/${stream}`))
    expect(checks.every((check) => check.verdict === 'missing' && check.value === 0)).toBe(true)
    expect(checkOf(checks, 'S16')?.reason).toBe('pass 0 / fail 0 / not-run 1')
  })

  it('gives each case exactly one verdict however many tests carry its tag', () => {
    const first = catalog.cases[0]!.id
    const results = caseResults([report({ tags: [`catalog:${first}`], tests: [passed, passed, failed] })], catalog)
    expect(oneVerdictEach(catalog.cases, results)).toEqual([])
    expect(results.find((result) => result.id === first)?.verdict).toBe('fail')
    expect(results.filter((result) => result.id === first)).toHaveLength(1)
  })

  it('passes a check only when every case of its stream passed', () => {
    const tags = (ids: string[]) => ids.map((id) => `catalog:${id}`)
    const all = small.cases.map((item) => item.id)
    expect(catalogChecks([report({ tags: tags(all), tests: [passed] })], measuredAt, small).every((check) => check.verdict === 'pass' && !('reason' in check))).toBe(true)
    const partial = catalogChecks([report({ tags: tags(all.slice(1)), tests: [passed] })], measuredAt, small)
    expect(checkOf(partial, 'S01')).toMatchObject({ verdict: 'missing', value: 0, reason: 'pass 0 / fail 0 / not-run 1' })
    expect(checkOf(partial, 'S04')?.verdict).toBe('pass')
  })

  it('keeps a check missing while some of its stream\'s cases pass and the rest did not run', () => {
    const streamCases = catalog.cases.filter((item) => item.stream === 'S13')
    const some = streamCases.slice(0, 5)
    const checks = catalogChecks([report({ tags: some.map((item) => `catalog:${item.id}`), tests: [passed] })], measuredAt, catalog)
    expect(streamCases.length).toBeGreaterThan(some.length)
    expect(checkOf(checks, 'S13')).toMatchObject({
      verdict: 'missing',
      value: some.length,
      reason: `pass ${String(some.length)} / fail 0 / not-run ${String(streamCases.length - some.length)}`,
    })
    expect(checkOf(checks, 'S01')?.verdict).toBe('missing')
  })

  it('lets a failing case outrank not-run cases, and counts flaky as failing and skipped as not-run', () => {
    const streamCases = catalog.cases.filter((item) => item.stream === 'S09')
    const [a, b, c] = streamCases as [CatalogCase, CatalogCase, CatalogCase]
    const checks = catalogChecks([report(
      { tags: [`catalog:${a.id}`], tests: [flaky] },
      { tags: [`catalog:${b.id}`], tests: [passed, skipped] },
      { tags: [`catalog:${c.id}`], tests: [passed] },
    )], measuredAt, catalog)
    expect(checkOf(checks, 'S09')).toMatchObject({ verdict: 'fail', value: 1 })
    expect(checkOf(checks, 'S09')?.reason).toContain(`fail: ${a.id}`)
    const results = caseResults([report({ tags: [`catalog:${b.id}`], tests: [passed, skipped] })], catalog)
    expect(results.find((result) => result.id === b.id)?.verdict).toBe('not-run')
  })

  it('refuses a tag that names no case, instead of dropping the result', () => {
    expect(() => caseResults([report({ tags: ['catalog:S01'], tests: [passed] })], catalog)).toThrow('S01')
    expect(() => caseResults([report({ tags: ['catalog:t1/A-01'], tests: [passed] })], catalog)).toThrow('t1/A-01')
  })

  it('detects a case with no verdict or two', () => {
    const results = caseResults([], small)
    expect(oneVerdictEach(small.cases, results.slice(1))).toEqual([`t1/S01 has 0 verdicts`])
    expect(oneVerdictEach(small.cases, [...results, results[0]!])).toEqual([`t1/S01 has 2 verdicts`])
  })
})
