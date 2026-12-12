import { expect, it } from 'vitest'
import { parsePowerLog } from '../perf/power'

it('rejects overlapping sleep and ambiguous or unreadable logs', () => {
  const start = Date.parse('2026-12-12T19:35:00Z')
  const end = start + 60_000
  const footer = '{"count":0,"finished":1}\n'
  const sleep = `${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000+0900', eventMessage: "Entering Sleep state due to 'Clamshell Sleep'" })}\n`
  const wake = `${JSON.stringify({ timestamp: '2026-12-13 04:35:30.000000+0900', eventMessage: 'Wake from Deep Idle' })}\n`
  expect(parsePowerLog(footer, start, end)).toBe(false)
  expect(parsePowerLog([sleep, wake, footer].join(''), start, end)).toBe(true)
  expect(parsePowerLog(`${wake}${footer}`, start, end)).toBeUndefined()
  expect(parsePowerLog(`malformed sleep\n${footer}`, start, end)).toBeUndefined()
  for (const eventMessage of ['Sleep state unclear', 'Wake state unclear', 'DarkWake state unclear']) {
    expect(parsePowerLog(`${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000+0900', eventMessage })}\n${footer}`, start, end)).toBeUndefined()
  }
  expect(parsePowerLog(`${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000', eventMessage: 'Entering Sleep state' })}\n${footer}`, start, end)).toBeUndefined()
  expect(parsePowerLog('', start, end)).toBeUndefined()
})
