import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareRecordingReport, recordingCheck } from '../scripts/status/audio-recording-to-status'
import { convert, qaStateChanges } from '../scripts/status/playwright-to-status'

const id = 'audio/recording/analysis'
const measuredAt = '2026-12-22T00:00:00Z'
const report = () => ({
  durationSec: 1800,
  loudness: { integratedLufs: -20, timeline: [{ timeSec: 0, momentaryLufs: -20, shortTermLufs: null }] },
  clipping: { count: 0, pass: true },
  silence: { thresholdDbfs: -60, longestSec: 5, maxSec: 5, pass: true },
  repetition: { periodSec: 16, minSec: 16, pass: true },
  sceneChanges: [{ sceneTimeSec: 30, swapAtSec: 35, pass: true }],
  pass: true,
})

describe('recording status conversion', () => {
  it('accepts measured values at the specified boundaries', () => {
    expect(recordingCheck(id, report(), measuredAt)).toMatchObject({ verdict: 'pass', value: -20, unit: 'LUFS' })
  })

  it('does not pass empty or invalid scene observations', () => {
    expect(recordingCheck(id, { ...report(), sceneChanges: [] }, measuredAt).verdict).toBe('missing')
    expect(recordingCheck(id, { ...report(), sceneChanges: [{ sceneTimeSec: 30, swapAtSec: null, pass: false }] }, measuredAt).verdict).toBe('fail')
    expect(recordingCheck(id, { ...report(), sceneChanges: [{ sceneTimeSec: 30, swapAtSec: 35.1, pass: true }] }, measuredAt).verdict).toBe('fail')
  })

  it('fails when duration, clipping, silence, or repetition violates its boundary', () => {
    const failures = [
      { ...report(), durationSec: 1799 },
      { ...report(), clipping: { count: 1, pass: false } },
      { ...report(), silence: { thresholdDbfs: -60, longestSec: 5.1, maxSec: 5, pass: false } },
      { ...report(), repetition: { periodSec: 15.9, minSec: 16, pass: false } },
    ]
    for (const value of failures) expect(recordingCheck(id, value, measuredAt).verdict).toBe('fail')
  })

  it('marks missing or differently configured measurements as missing', () => {
    expect(recordingCheck(id, undefined, measuredAt).verdict).toBe('missing')
    expect(recordingCheck(id, { ...report(), silence: { thresholdDbfs: -60, longestSec: 0, maxSec: 10, pass: true } }, measuredAt).verdict).toBe('missing')
    expect(recordingCheck(id, { ...report(), repetition: { periodSec: null, minSec: 8, pass: true } }, measuredAt).verdict).toBe('missing')
    expect(recordingCheck(id, { ...report(), repetition: { periodSec: null, minSec: 16, pass: true } }, measuredAt).verdict).toBe('missing')
    expect(() => recordingCheck('ux/4', report(), measuredAt)).toThrow('invalid recording check ID')
  })

  it('keeps existing checks and marks a missing analysis as missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audio-status-'))
    try {
      const checksPath = join(dir, 'checks.json')
      writeFileSync(checksPath, JSON.stringify([{ id: 'ux/4', verdict: 'pass' }, { id, verdict: 'pass' }]))
      execFileSync(process.execPath, ['scripts/status/audio-recording-to-status.ts', 'merge', checksPath, join(dir, 'missing.json'), id])
      const checks: unknown = JSON.parse(readFileSync(checksPath, 'utf8'))
      expect(checks).toMatchObject([{ id: 'ux/4', verdict: 'pass' }, { id, verdict: 'missing' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('adds the recording QA count to the nightly report, including on job failure', () => {
    const base = { suites: [] }
    const prepared = prepareRecordingReport(base, 4, 'failure') as Parameters<typeof convert>[0][number]
    expect(qaStateChanges([prepared])).toMatchObject({ kind: 'counted', total: 4 })
    expect(convert([prepared], 'nightly', measuredAt).find((check) => check.id === id)).toMatchObject({ id, verdict: 'fail' })
    const unavailable = prepareRecordingReport({ suites: [] }, undefined, 'failure') as Parameters<typeof convert>[0][number]
    expect(qaStateChanges([unavailable])).toMatchObject({ kind: 'counted', total: 0 })
    expect(convert([unavailable], 'nightly', measuredAt).find((check) => check.id === id)).toMatchObject({ id, verdict: 'fail' })
  })

  it('does not turn a failed recording job into a pass when analysis passes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audio-merge-'))
    try {
      const checksPath = join(dir, 'checks.json')
      const analysisPath = join(dir, 'analysis.json')
      writeFileSync(checksPath, JSON.stringify([{ id, verdict: 'fail' }]))
      writeFileSync(analysisPath, JSON.stringify(report()))
      execFileSync(process.execPath, ['scripts/status/audio-recording-to-status.ts', 'merge', checksPath, analysisPath, id])
      const checks: unknown = JSON.parse(readFileSync(checksPath, 'utf8'))
      expect(checks).toMatchObject([{ id, verdict: 'fail', reason: 'recording job failed' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
