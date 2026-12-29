import { expect, it } from 'vitest'
import { judgeT0 } from '../scripts/status/t0-records'

it('does not report a failed run as a product failure when load and sleep evidence is missing', () => {
  const commit = 'a'.repeat(40)
  const result = judgeT0({
    commit,
    now: '2026-12-29T00:00:00.000Z',
    records: { schema: 't0/v1', runs: [{ scenario: 'save-quit', commit, failure: 'save failed' }] },
  })
  expect(result.get('t1/R-08')?.verdict).toBe('unmeasurable')
})
