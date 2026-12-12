import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sleepOverlap, type PowerEvent } from './contract'

const execute = promisify(execFile)
const format = (date: Date): string => date.toISOString().slice(0, 19).replace('T', ' ')

export const parsePowerLog = (output: string, start: number, end: number): boolean | undefined => {
  const lines = output.split('\n')
  if (!lines[0]?.startsWith('Timestamp') || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
  const events: Array<PowerEvent> = [{ at: start - 1, kind: 'wake' }]
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const timestamp = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})/.exec(line)?.[1]
    if (timestamp === undefined) return undefined
    const at = Date.parse(`${timestamp.replace(' ', 'T')}Z`)
    if (!Number.isFinite(at)) return undefined
    if (line.includes('Entering Sleep state')) events.push({ at, kind: 'sleep' })
    else if (/\b(?:DarkWake|Wake) (?:to FullWake )?from\b/.test(line)) {
      if (at >= start && events.at(-1)?.kind !== 'sleep') return undefined
      events.push({ at, kind: 'wake' })
    }
    else if (/\b(?:Sleep|Wake|DarkWake)\b/.test(line)) return undefined
  }
  return sleepOverlap(events, start, end)
}

export type PowerLog = {
  readonly output: string | null
  readonly error: string | null
  readonly coverage: 'unverified'
  readonly overlap: boolean | null
  readonly valid: boolean
}

export const readPowerLog = async (start: Date, end: Date): Promise<PowerLog> => {
  try {
    const { stdout } = await execute('/usr/bin/log', [
      'show', '--start', format(start), '--end', format(new Date(end.getTime() + 999)), '--style', 'compact',
      '--predicate', 'subsystem == "com.apple.powerd" AND category == "sleepWake"',
    ], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, TZ: 'UTC' } })
    const overlap = parsePowerLog(stdout, start.getTime(), end.getTime())
    return { output: stdout, error: null, coverage: 'unverified' as const, overlap: overlap ?? null, valid: overlap === false }
  } catch (error) {
    return { output: null, error: String(error), coverage: 'unverified' as const, overlap: null, valid: false }
  }
}
