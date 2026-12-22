type ObjectValue = Record<string, unknown>
type Verdict = 'pass' | 'fail' | 'missing'

const object = (value: unknown): ObjectValue | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export const recordingCheck = (id: string, report: unknown, measuredAt: string) => {
  if (!/^audio\/recording\/[A-Za-z0-9][A-Za-z0-9/-]*$/.test(id)) throw new Error('invalid recording check ID')
  const data = object(report)
  const clipping = object(data?.['clipping'])
  const silence = object(data?.['silence'])
  const repetition = object(data?.['repetition'])
  const loudness = object(data?.['loudness'])
  const scenes = data?.['sceneChanges']
  const duration = data?.['durationSec']
  const reasons: string[] = []
  let verdict: Verdict = 'pass'
  const missing = (reason: string): void => { if (verdict !== 'fail') verdict = 'missing'; reasons.push(reason) }
  const fail = (reason: string): void => { verdict = 'fail'; reasons.push(reason) }

  if (!finite(duration) || duration < 0) missing('recording duration unavailable')
  else if (duration < 1800) fail('recording shorter than 30 minutes')

  const clipCount = clipping?.['count']
  if (!finite(clipCount) || !Number.isSafeInteger(clipCount) || clipCount < 0 || typeof clipping?.['pass'] !== 'boolean') {
    missing('clipping measurement unavailable')
  } else if (clipCount !== 0 || !clipping['pass']) fail('clipping detected')

  const longest = silence?.['longestSec']
  if (!finite(longest) || longest < 0 || silence?.['thresholdDbfs'] !== -60 || silence['maxSec'] !== 5 || typeof silence['pass'] !== 'boolean') {
    missing('silence measurement unavailable')
  } else if (longest > 5 || !silence['pass']) fail('silence exceeds 5 seconds')

  const period = repetition?.['periodSec']
  if (repetition?.['minSec'] !== 16 || typeof repetition['pass'] !== 'boolean' || (period !== null && (!finite(period) || period < 0))) {
    missing('repetition measurement unavailable')
  } else if (!repetition['pass']) fail('repetition period is unavailable or below 16 seconds')
  else if (period === null) missing('repetition period unavailable')
  else if (finite(period) && period < 16) fail('repetition period is below 16 seconds')

  if (!Array.isArray(scenes) || scenes.length === 0) missing('scene changes unavailable')
  else for (const value of scenes) {
    const scene = object(value)
    const at = scene?.['sceneTimeSec']
    const swap = scene?.['swapAtSec']
    if (!finite(at) || at < 0 || typeof scene?.['pass'] !== 'boolean' || (swap !== null && !finite(swap))) {
      missing('invalid scene change measurement')
    } else if (scene['pass'] !== true || swap === null || (finite(swap) && (swap < at || swap > at + 5))) {
      fail('scene change did not produce a track swap within 5 seconds')
    }
  }

  const integrated = loudness?.['integratedLufs']
  if ((integrated !== null && !finite(integrated)) || !Array.isArray(loudness?.['timeline'])) missing('loudness measurement unavailable')
  return {
    id,
    title: '30-minute recording analysis',
    group: 'audio',
    owner: 'mc-host-web',
    verdict,
    ...(finite(integrated) ? { value: integrated, unit: 'LUFS' } : {}),
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
    evidence: [],
    testRef: { file: 'e2e/nightly/audio-recording.recording.ts' },
    measuredAt,
  }
}
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'


if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [checksPath, reportPath, id, extra] = process.argv.slice(2)
  if (checksPath === undefined || reportPath === undefined || id === undefined || extra !== undefined) {
    throw new Error('usage: audio-recording-to-status.ts <checks.json> <analysis.json> <check-id>')
  }
  const checks: unknown = JSON.parse(readFileSync(checksPath, 'utf8'))
  if (!Array.isArray(checks) || checks.some((check: unknown) => object(check)?.['id'] === id)) {
    throw new Error('invalid status checks or duplicate recording check')
  }
  let report: unknown
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'))
  } catch {
    report = undefined
  }
  checks.push(recordingCheck(id, report, new Date().toISOString()))
  writeFileSync(checksPath, JSON.stringify(checks, null, 2))
}
