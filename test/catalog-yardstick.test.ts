import { describe, expect, it } from 'vitest'
import { CATALOG_STREAMS, loadCatalog } from '../e2e/catalog/cases/generate.ts'
import { MARKED_IN_SCOPE, OUT_OF_YARDSTICK } from '../e2e/catalog/yardstick.ts'
import { caseResults, catalogChecks } from '../scripts/status/catalog-to-status.ts'

const measuredAt = '2026-12-15T00:00:00Z'
const catalog = loadCatalog()
const passing = (ids: readonly string[]) => ({
  suites: [{ specs: [{ tags: ids.map((id) => `catalog:${id}`), tests: [{ status: 'expected', results: [{ status: 'passed' }] }] }] }],
})
const marked = (item: { title: string }) => item.title.includes('基準外')

describe('cases outside the yardstick', () => {
  // Shrinking the denominator is the operator's decision, not a change made to turn a check green.
  it('excludes exactly these two cases', () => {
    expect(OUT_OF_YARDSTICK).toEqual(['t1/G-10', 't1/R-09'])
    expect(catalogChecks([], measuredAt, catalog).reduce((sum, check) => sum + Number(/\d+/.exec(check.threshold)![0]), 0))
      .toBe(catalog.cases.length - 2)
  })

  it('classifies every catalog row that says 基準外, and excludes no other row', () => {
    expect(catalog.cases.filter(marked).map((item) => item.id).sort())
      .toEqual([...OUT_OF_YARDSTICK, ...Object.keys(MARKED_IN_SCOPE)].sort())
    // C-07 is in no stream, so it is in no denominator to begin with.
    expect(catalog.unassigned.filter(marked).map((item) => item.id)).toEqual(['t1/C-07'])
  })

  it('never counts an excluded case as a pass, even when a tagged test passes', () => {
    const results = caseResults([passing(OUT_OF_YARDSTICK)], catalog)
    expect(results.filter((result) => OUT_OF_YARDSTICK.includes(result.id)).map((result) => result.verdict))
      .toEqual(['out-of-yardstick', 'out-of-yardstick'])
    expect(catalogChecks([passing(OUT_OF_YARDSTICK)], measuredAt, catalog).every((check) => check.value === 0)).toBe(true)
  })

  it('passes a stream on its in-scope cases and still names the excluded one', () => {
    const inScope = catalog.cases.filter((item) => item.stream === 'S04' && !OUT_OF_YARDSTICK.includes(item.id))
    const check = catalogChecks([passing(inScope.map((item) => item.id))], measuredAt, catalog)
      .find((entry) => entry.id === 'catalog/S04')
    expect(check).toMatchObject({
      verdict: 'pass',
      value: inScope.length,
      threshold: `全 ${String(inScope.length)} ケース`,
      reason: '基準外 1 件（分母に含めない）: t1/G-10',
    })
  })

  it('names the excluded case on a check that does not pass', () => {
    const check = catalogChecks([], measuredAt, catalog).find((entry) => entry.id === 'catalog/S11')
    expect(check?.verdict).toBe('missing')
    expect(check?.reason).toMatch(/^pass 0 \/ fail 0 \/ not-run \d+。基準外 1 件（分母に含めない）: t1\/R-09$/)
  })

  it('leaves no stream without a case in scope', () => {
    for (const stream of CATALOG_STREAMS) {
      expect(catalog.cases.some((item) => item.stream === stream && !OUT_OF_YARDSTICK.includes(item.id)), stream).toBe(true)
    }
  })
})
