import { type PowerEvent, sleepOverlap } from './contract'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const ZERO = 0
const ONE = 1
const ISO_SECONDS = 19
const END_PADDING_MS = 999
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
const eventFor = (entry: LogEntry): PowerEvent | null | undefined => {
  if (typeof entry.timestamp !== 'string' || typeof entry.eventMessage !== 'string' || !/[+-]\d{4}$/.test(entry.timestamp)) { return }
  const at = Date.parse(entry.timestamp.replace(' ', 'T'))
  if (!Number.isFinite(at)) { return }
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

const decodeEvents = (lines: ReadonlyArray<string>, start: number): Array<PowerEvent> | undefined => {
  const footer = decode(lines.at(-ONE) ?? '')
  if (footer?.finished !== ONE) { return }
  const events: Array<PowerEvent> = [{ at: start - ONE, kind: 'wake' }]
  for (const line of lines.slice(ZERO, -ONE)) {
    if (!appendEvent(line, start, events)) { return }
  }
  return events
}

export const parsePowerLog = (output: string, start: number, end: number): boolean | undefined => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) { return }
  const events = decodeEvents(output.trim().split('\n'), start)
  if (!events) { return }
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
      'show', '--start', format(start), '--end', format(new Date(end.getTime() + END_PADDING_MS)), '--style', 'ndjson',
      '--predicate', 'subsystem == "com.apple.powerd" AND category == "sleepWake"',
    ], { env: { ...process.env, TZ: 'UTC' }, maxBuffer: MAX_LOG_BYTES, timeout: TIMEOUT_MS })
    const overlap = parsePowerLog(stdout, start.getTime(), end.getTime())
    return { coverage: 'unverified', error: null, output: stdout, overlap: overlap ?? null, valid: overlap === false }
  } catch (error) {
    return { coverage: 'unverified', error: String(error), output: null, overlap: null, valid: false }
  }
}
