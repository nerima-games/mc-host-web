import { expect, it } from 'vitest'
import { coversStart, parsePowerLog } from '../perf/power'

it('rejects overlapping sleep and ambiguous or unreadable logs', () => {
  const start = Date.parse('2026-12-12T19:35:00Z')
  const end = start + 60_000
  const footer = '{"count":0,"finished":1}\n'
  const sleep = `${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000+0900', eventMessage: "Entering Sleep state due to 'Clamshell Sleep'" })}\n`
  const wake = `${JSON.stringify({ timestamp: '2026-12-13 04:35:30.000000+0900', eventMessage: 'Wake from Deep Idle' })}\n`
  const older = `${JSON.stringify({ timestamp: '2026-12-13 04:00:00.000000+0900', eventMessage: 'Current PerfMode: Restricted' })}\n`
  expect(parsePowerLog(`${older}${footer}`, start, end)).toBe(false)
  expect(parsePowerLog([older, sleep, wake, footer].join(''), start, end)).toBe(true)
  expect(parsePowerLog(`${older}${wake}${footer}`, start, end)).toBeUndefined()
  expect(parsePowerLog(`${older}malformed sleep\n${footer}`, start, end)).toBeUndefined()
  for (const eventMessage of ['Sleep state unclear', 'Wake state unclear', 'DarkWake state unclear']) {
    expect(parsePowerLog(`${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000+0900', eventMessage })}\n${older}${footer}`, start, end)).toBeUndefined()
  }
  expect(parsePowerLog(`${JSON.stringify({ timestamp: '2026-12-13 04:35:20.000000', eventMessage: 'Entering Sleep state' })}\n${older}${footer}`, start, end)).toBeUndefined()
  expect(parsePowerLog('', start, end)).toBeUndefined()
})

it('rejects a power log that does not reach back past the measured window', () => {
  const start = Date.parse('2026-12-12T19:35:00Z')
  const end = start + 60_000
  const footer = '{"count":0,"finished":1}\n'
  const entry = (timestamp: string, eventMessage: string): string => `${JSON.stringify({ timestamp, eventMessage })}\n`
  const inside = entry('2026-12-13 04:35:20.000000+0900', 'Current PerfMode: Restricted')
  for (const output of [footer, `${inside}${footer}`]) {
    expect(coversStart(output, start)).toBe(false)
    expect(parsePowerLog(output, start, end)).toBeUndefined()
  }
  // Entries older than the window prove coverage and are not judged, even when their wording is unknown.
  const older = entry('2026-12-13 03:00:00.000000+0900', 'Wake scheduled by com.apple.alarm')
  expect(coversStart(`${older}${footer}`, start)).toBe(true)
  expect(parsePowerLog(`${older}${inside}${footer}`, start, end)).toBe(false)
})
