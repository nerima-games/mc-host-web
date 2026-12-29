import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { LoadEvidence } from './load'

const execute = promisify(execFile)
const TIMEOUT_MS = 60_000
const LOG_MEBIBYTES = 256
const BYTES_PER_KIB = 1024
const MAX_LOG_BYTES = LOG_MEBIBYTES * BYTES_PER_KIB * BYTES_PER_KIB
const MILLISECONDS = 1_000
const ONE = 1
const entryPattern = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) ([+-]\d{4})\s+([^\t]+)\t/

const entries = (output: string): Array<{ at: number; kind: string }> | undefined => {
  const result: Array<{ at: number; kind: string }> = []
  for (const line of output.split('\n')) {
    if (!/^\d{4}-/.test(line)) { continue }
    const match = entryPattern.exec(line)
    if (!match) { return }
    const at = Date.parse(`${match[1]!.replace(' ', 'T')}${match[2]}`)
    if (!Number.isFinite(at)) { return }
    result.push({ at, kind: match[3]!.trim() })
  }
  return result
}

export const coversStart = (output: string, start: number): boolean =>
  entries(output)?.some(entry => entry.at <= start) ?? false

const overlapOf = (records: Array<{ at: number; kind: string }> | undefined, start: number, end: number): boolean | undefined => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) { return }
  if (!records || !records.some(entry => entry.at <= start)) { return }
  const events = records.filter(entry => ['Sleep', 'Wake', 'DarkWake'].includes(entry.kind)).sort((left, right) => left.at - right.at)
  const firstSecond = Math.floor(start / MILLISECONDS) * MILLISECONDS
  if (events.filter(entry => entry.at < firstSecond).at(-ONE)?.kind === 'Sleep') { return true }
  return events.some(entry => entry.at >= firstSecond && entry.at <= end)
}

export const parsePowerLog = (output: string, start: number, end: number): boolean | undefined =>
  overlapOf(entries(output), start, end)

export type PowerLog = {
  readonly output: string | null
  readonly error: string | null
  readonly coverage: 'unverified' | 'verified'
  readonly overlap: boolean | null
  readonly valid: boolean
  readonly source: 'pmset -g log'
  readonly start: number
  readonly end: number
  readonly first: number | null
}

export const validPower = (value: unknown, window: LoadEvidence): boolean => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) { return false }
  const power = value as Partial<PowerLog>
  return power.source === 'pmset -g log' && power.coverage === 'verified' && power.overlap === false && power.valid === true && power.error === null
    && power.start === window.start && power.end === window.end
    && typeof power.first === 'number' && Number.isFinite(power.first) && power.first <= window.start
}

export const readPowerLog = async (start: Date, end: Date): Promise<PowerLog> => {
  const window = { source: 'pmset -g log' as const, start: start.getTime(), end: end.getTime() }
  try {
    const { stdout } = await execute('/usr/bin/pmset', ['-g', 'log'], { maxBuffer: MAX_LOG_BYTES, timeout: TIMEOUT_MS })
    const records = entries(stdout)
    const overlap = overlapOf(records, window.start, window.end)
    const first = records?.reduce<number | null>((value, entry) => value === null ? entry.at : Math.min(value, entry.at), null) ?? null
    const events = records?.filter(entry => entry.at <= window.end && ['Sleep', 'Wake', 'DarkWake'].includes(entry.kind)) ?? []
    return { ...window, first, coverage: first !== null && first <= window.start ? 'verified' : 'unverified', error: null, output: JSON.stringify(events), overlap: overlap ?? null, valid: overlap === false }
  } catch (error) {
    return { ...window, first: null, coverage: 'unverified', error: String(error), output: null, overlap: null, valid: false }
  }
}
