import { expect, it } from 'vitest'
import { parsePowerLog } from '../perf/power'

it('rejects overlapping sleep and ambiguous or unreadable logs', () => {
  const start = Date.parse('2026-12-12T19:35:00Z')
  const end = start + 60_000
  const header = 'Timestamp               Ty Process[PID:TID]\n'
  const sleep = "2026-12-12 19:35:20.000 Df powerd [com.apple.powerd:sleepWake] Entering Sleep state due to 'Clamshell Sleep'\n"
  const wake = '2026-12-12 19:35:30.000 Df powerd [com.apple.powerd:sleepWake] Wake from Deep Idle\n'
  expect(parsePowerLog(header, start, end)).toBe(false)
  expect(parsePowerLog([header, sleep, wake].join(''), start, end)).toBe(true)
  expect(parsePowerLog(header + wake, start, end)).toBeUndefined()
  expect(parsePowerLog([header, 'malformed sleep'].join(''), start, end)).toBeUndefined()
  expect(parsePowerLog('', start, end)).toBeUndefined()
})
