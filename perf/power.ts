import type { LoadEvidence } from './load'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const TIMEOUT_MS = 60_000
const LOG_MEBIBYTES = 256
const BYTES_PER_KIB = 1024
const MAX_LOG_BYTES = LOG_MEBIBYTES * BYTES_PER_KIB * BYTES_PER_KIB
const MILLISECONDS = 1_000
const ZERO = 0
const ONE = 1
const entryPattern = /^(?<time>\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (?<offset>[+-]\d{4})\s+(?<kind>[^\t]+)\t/
const assertionsFooter = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4} : Showing all currently held IOKit power assertions$/

type Entry = { at: number; kind: string }

const entryOf = (line: string): Entry | null | undefined => {
  if (!/^\d{4}-/.test(line) || assertionsFooter.test(line)) { return null }
  const match = entryPattern.exec(line)
  if (!match?.groups) { return }
  const at = Date.parse(`${match.groups['time']!.replace(' ', 'T')}${match.groups['offset']}`)
  if (!Number.isFinite(at)) { return }
  return { at, kind: match.groups['kind']!.trim() }
}

const entries = (output: string): Array<Entry> | undefined => {
  const result: Array<Entry> = []
  for (const line of output.split('\n')) {
    const entry = entryOf(line)
    if (typeof entry === 'undefined') { return }
    if (entry !== null) { result.push(entry) }
  }
  return result
}

export const coversStart = (output: string, start: number): boolean =>
  entries(output)?.some(entry => entry.at <= start) ?? false

const overlapOf = (records: Array<Entry> | undefined, start: number, end: number): boolean | undefined => {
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

const earliest = (records: Array<Entry> | undefined): number | null => {
  if (!records?.length) { return null }
  return records.reduce((value, entry) => Math.min(value, entry.at), records[ZERO]!.at)
}

const coverageOf = (first: number | null, start: number): PowerLog['coverage'] => {
  if (first !== null && first <= start) { return 'verified' }
  return 'unverified'
}

export const readPowerLog = async (start: Date, end: Date): Promise<PowerLog> => {
  const window = { end: end.getTime(), source: 'pmset -g log' as const, start: start.getTime() }
  try {
    const { stdout } = await execute('/usr/bin/pmset', ['-g', 'log'], { maxBuffer: MAX_LOG_BYTES, timeout: TIMEOUT_MS })
    const records = entries(stdout)
    const overlap = overlapOf(records, window.start, window.end)
    const first = earliest(records)
    const events = records?.filter(entry => entry.at <= window.end && ['Sleep', 'Wake', 'DarkWake'].includes(entry.kind)) ?? []
    return { ...window, coverage: coverageOf(first, window.start), error: null, first, output: JSON.stringify(events), overlap: overlap ?? null, valid: overlap === false }
  } catch (error) {
    return { ...window, coverage: 'unverified', error: String(error), first: null, output: null, overlap: null, valid: false }
  }
}
