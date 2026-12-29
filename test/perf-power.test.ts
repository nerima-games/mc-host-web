import { expect, it } from 'vitest'
import { coversStart, parsePowerLog } from '../perf/power'

it('checks pmset event types and the measured window', () => {
  const start = Date.parse('2026-12-12T19:35:00Z')
  const end = start + 60_000
  const older = '2026-12-13 04:00:00 +0900 Assertions\tentry\n'
  const event = (kind: string, time = '04:35:20') => `2026-12-13 ${time} +0900 ${kind}\tdetail\n`
  expect(coversStart(older, start)).toBe(true)
  expect(parsePowerLog(older, start, end)).toBe(false)
  for (const kind of ['Sleep', 'Wake', 'DarkWake']) {
    expect(parsePowerLog(older + event(kind), start, end)).toBe(true)
  }
  expect(parsePowerLog(older + event('Wake Requests'), start, end)).toBe(false)
  expect(parsePowerLog(older + event('Sleep', '04:36:01'), start, end)).toBe(false)
  expect(parsePowerLog(older + event('Sleep', '04:35:00'), start + 500, end)).toBe(true)
  expect(parsePowerLog(older + event('Sleep', '04:34:00'), start, end)).toBe(true)
  expect(parsePowerLog(older + event('Sleep', '04:34:00') + event('Wake', '04:34:30'), start, end)).toBe(false)
  expect(parsePowerLog(event('Sleep'), start, end)).toBeUndefined()
  expect(parsePowerLog(`${older}2026-12-13 malformed\n`, start, end)).toBeUndefined()
  expect(parsePowerLog(`${older}2026-12-13 04:35:20 Sleep\tdetail\n`, start, end)).toBeUndefined()
  expect(parsePowerLog('', start, end)).toBeUndefined()
})
