import { type PowerEvent, sleepOverlap } from './contract'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const ZERO = 0
const ONE = 1
const ISO_SECONDS = 19
const END_PADDING_MS = 999
// The powerd daemon can stay quiet for many minutes, so look far enough back to find an entry older than the window.
const LOOKBACK_MS = 86_400_000
const TIMEOUT_MS = 20_000
const LOG_MEBIBYTES = 16
const BYTES_PER_KIB = 1024
const MAX_LOG_BYTES = LOG_MEBIBYTES * BYTES_PER_KIB * BYTES_PER_KIB
const format = (date: Date): string => date.toISOString().slice(ZERO, ISO_SECONDS).replace('T', ' ')

type LogEntry = { timestamp?: unknown; eventMessage?: unknown; finished?: unknown }
const decode = (line: string): LogEntry | null => {
  try {
    const value: unknown = JSON.parse(line)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) { return null }
    return value as LogEntry
  } catch { return null }
}

const classifyEvent = (at: number, message: string): PowerEvent | null | undefined => {
  if (message.includes('Entering Sleep state')) { return { at, kind: 'sleep' } }
  if (/\b(?:DarkWake|Wake) (?:to FullWake )?from\b/.test(message)) { return { at, kind: 'wake' } }
  if (/\b(?:Sleep|Wake|DarkWake)\b/.test(message)) { return }
  return null
}
const timeOf = (entry: LogEntry | null): number => {
  if (typeof entry?.timestamp !== 'string' || !/[+-]\d{4}$/.test(entry.timestamp)) { return Number.NaN }
  return Date.parse(entry.timestamp.replace(' ', 'T'))
}

const eventFor = (entry: LogEntry): PowerEvent | null | undefined => {
  const at = timeOf(entry)
  if (!Number.isFinite(at) || typeof entry.eventMessage !== 'string') { return }
  return classifyEvent(at, entry.eventMessage)
}

const eventForLine = (line: string): PowerEvent | null | undefined => {
  const entry = decode(line)
  if (entry === null) { return }
  return eventFor(entry)
}

const appendEvent = (line: string, start: number, events: Array<PowerEvent>): boolean => {
  const event = eventForLine(line)
  if (typeof event === 'undefined') { return false }
  if (event === null) { return true }
  if (event.kind === 'wake' && event.at >= start && events.at(-ONE)?.kind !== 'sleep') { return false }
  events.push(event)
  return true
}

// An unreadable time compares false, so such a line is still judged.
const isBefore = (line: string, start: number): boolean => timeOf(decode(line)) < start

/** The retained log reaches back past the window only if it holds an entry older than its start. */
export const coversStart = (output: string, start: number): boolean => output.split('\n').some(line => isBefore(line, start))

const decodeEvents = (lines: ReadonlyArray<string>, start: number): Array<PowerEvent> | undefined => {
  const footer = decode(lines.at(-ONE) ?? '')
  if (footer?.finished !== ONE) { return }
  const events: Array<PowerEvent> = [{ at: start - ONE, kind: 'wake' }]
  for (const line of lines.slice(ZERO, -ONE).filter(candidate => !isBefore(candidate, start))) {
    if (!appendEvent(line, start, events)) { return }
  }
  return events
}

export const parsePowerLog = (output: string, start: number, end: number): boolean | undefined => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || !coversStart(output, start)) { return }
  const events = decodeEvents(output.trim().split('\n'), start)
  if (!events) { return }
  return sleepOverlap(events, start, end)
}

export type PowerLog = {
  readonly output: string | null
  readonly error: string | null
  readonly coverage: 'unverified' | 'verified'
  readonly overlap: boolean | null
  readonly valid: boolean
}

const coverageOf = (output: string, start: number): PowerLog['coverage'] => {
  if (coversStart(output, start)) { return 'verified' }
  return 'unverified'
}

export const readPowerLog = async (start: Date, end: Date): Promise<PowerLog> => {
  try {
    const { stdout } = await execute('/usr/bin/log', [
      'show', '--start', format(new Date(start.getTime() - LOOKBACK_MS)), '--end', format(new Date(end.getTime() + END_PADDING_MS)), '--style', 'ndjson',
      '--predicate', 'subsystem == "com.apple.powerd" AND category == "sleepWake"',
    ], { env: { ...process.env, TZ: 'UTC' }, maxBuffer: MAX_LOG_BYTES, timeout: TIMEOUT_MS })
    const overlap = parsePowerLog(stdout, start.getTime(), end.getTime())
    return { coverage: coverageOf(stdout, start.getTime()), error: null, output: stdout, overlap: overlap ?? null, valid: overlap === false }
  } catch (error) {
    return { coverage: 'unverified', error: String(error), output: null, overlap: null, valid: false }
  }
}
