/**
 * Converts the measurements in perf-results/*.json into a `status/v1`
 * file (mc-compose `scripts/status/schema.ts`) for the T0 tier. R1-R5 are the
 * DoD-5 thresholds and R6 is DoD-7 (completion-criteria.md); the thresholds
 * below are those documents' numbers, not tuned to the measurement.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const RESULT_DIR = join(process.cwd(), 'perf-results')
const OUTPUT = join(RESULT_DIR, 'status-v1.json')

const MIN_FPS_R5 = 65
const MIN_FPS_R8 = 41.7
const MAX_P99_MS = 50
const MAX_RING_MS = 5_000
const MAX_HEAP_RATIO = 1.5
const DOD7_SECONDS = 7_200

type Verdict = 'pass' | 'fail' | 'missing' | 'unmeasurable'

interface Context { machine: string; commit: string; load1: number; renderer: string; browserVersion: string }
interface RenderResult {
  radius: number
  context: Context
  steady: { p99DtMs: number; gameFps: number }
  move: { ringRenderedMs: number | null }
}
interface SoakResult {
  context: Context
  durationSeconds: number
  errors: number
  crashes: number
  corruptSaves: number | null
  heapBytes: { ratio: number }
  qaStateChangingCommands: number
}

interface Check {
  id: string
  title: string
  group: 'perf'
  owner: string
  verdict: Verdict
  value?: number
  threshold: string
  unit: string
  reason?: string
  evidence: Array<{ kind: 'json'; path: string; caption: string }>
  testRef: { file: string }
  measuredAt: string
}

const readJson = <T>(name: string): { value: T; mtime: Date } | undefined => {
  try {
    return { value: JSON.parse(readFileSync(join(RESULT_DIR, name), 'utf8')) as T, mtime: statSync(join(RESULT_DIR, name)).mtime }
  } catch {
    return undefined
  }
}

const render = (radius: number) => readJson<RenderResult>(`render-r${String(radius)}.json`)
const soak = readJson<SoakResult>('soak.json')

const owner = 'mc-host-web'
const check = (
  id: string,
  title: string,
  threshold: string,
  unit: string,
  file: string,
  testFile: string,
  measured: { value?: number; verdict: Verdict; reason?: string; mtime?: Date } | undefined,
): Check => ({
  id,
  title,
  group: 'perf',
  owner,
  verdict: measured?.verdict ?? 'missing',
  ...(measured?.value !== undefined && Number.isFinite(measured.value) ? { value: Number(measured.value.toFixed(3)) } : {}),
  threshold,
  unit,
  ...(measured?.reason === undefined ? {} : { reason: measured.reason }),
  evidence: [{ kind: 'json', path: file, caption: file }],
  testRef: { file: testFile },
  measuredAt: (measured?.mtime ?? new Date()).toISOString(),
})

const judge = (value: number, pass: boolean, mtime: Date): { value: number; verdict: Verdict; mtime: Date } =>
  ({ value, verdict: pass ? 'pass' : 'fail', mtime })

const r5 = render(5)
const r8 = render(8)
const worst = (pick: (result: RenderResult) => number) => {
  const results = [r5, r8].filter((entry) => entry !== undefined)
  if (results.length === 0) return undefined
  const mtime = new Date(Math.max(...results.map((entry) => entry.mtime.getTime())))
  return { value: Math.max(...results.map((entry) => pick(entry.value))), mtime }
}
const p99 = worst((result) => result.steady.p99DtMs)
const ring = worst((result) => result.move.ringRenderedMs ?? Number.POSITIVE_INFINITY)

const soakShort = soak !== undefined && soak.value.durationSeconds < DOD7_SECONDS
const shortReason = soak === undefined ? undefined : `soak ran ${soak.value.durationSeconds.toFixed(0)} s; the criterion needs ${String(DOD7_SECONDS)} s`

const checks: Array<Check> = [
  check('perf/R1', 'Render distance 5 sustains at least 65 fps on SwiftShader', '>= 65 fps', 'fps', 'render-r5.json', 'perf/render.perf.ts',
    r5 && judge(r5.value.steady.gameFps, r5.value.steady.gameFps >= MIN_FPS_R5, r5.mtime)),
  check('perf/R2', 'Render distance 8 sustains at least 41.7 fps on SwiftShader', '>= 41.7 fps', 'fps', 'render-r8.json', 'perf/render.perf.ts',
    r8 && judge(r8.value.steady.gameFps, r8.value.steady.gameFps >= MIN_FPS_R8, r8.mtime)),
  check('perf/R3', 'Frame-time p99 is at most 50 ms (worst of distances 5 and 8)', '<= 50 ms', 'ms', 'render-r5.json', 'perf/render.perf.ts',
    p99 && judge(p99.value, p99.value <= MAX_P99_MS, p99.mtime)),
  check('perf/R4', 'The visible ring is rendered within 5 s of a 200-block move (worst of distances 5 and 8)', '<= 5000 ms', 'ms', 'render-r5.json', 'perf/render.perf.ts',
    ring && {
      ...judge(ring.value, ring.value <= MAX_RING_MS, ring.mtime),
      ...(Number.isFinite(ring.value) ? {} : { reason: 'the ring was not fully rendered before the harness gave up waiting' }),
    }),
  check('perf/R5', 'Heap after the session is at most 1.5x the start', '<= 1.5 x', 'ratio', 'soak.json', 'perf/soak.perf.ts',
    soak && (soakShort
      ? { value: soak.value.heapBytes.ratio, verdict: 'unmeasurable', reason: shortReason ?? '', mtime: soak.mtime }
      : judge(soak.value.heapBytes.ratio, soak.value.heapBytes.ratio <= MAX_HEAP_RATIO, soak.mtime))),
  check('perf/R6', 'A 2-hour session has 0 errors, 0 crashes and 0 corrupt saves', '7200 s, 0 errors, 0 crashes, 0 corrupt saves', 'failures', 'soak.json', 'perf/soak.perf.ts',
    soak && (soakShort
      ? { value: soak.value.errors + soak.value.crashes + (soak.value.corruptSaves ?? 0), verdict: 'unmeasurable', reason: shortReason ?? '', mtime: soak.mtime }
      : judge(
        soak.value.errors + soak.value.crashes + (soak.value.corruptSaves ?? 1),
        soak.value.errors === 0 && soak.value.crashes === 0 && soak.value.corruptSaves === 0,
        soak.mtime,
      ))),
]

const results = readdirSync(RESULT_DIR)
  .filter((name) => /^(render-r\d+|soak)\.json$/.test(name))
  .map((name) => ({ name, mtime: statSync(join(RESULT_DIR, name)).mtime.getTime() }))
if (results.length === 0) throw new Error(`no measurements in ${RESULT_DIR}`)
const context = (r5 ?? r8 ?? soak)?.value.context
if (context === undefined) throw new Error('measurements carry no run context')
if (!/^[0-9a-f]{40}$/.test(context.commit)) throw new Error(`commit "${context.commit}" is not a 40-hex id`)
const packageVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version

const run = {
  schema: 'status/v1',
  repo: 'nerima-games/mc-host-web',
  workflow: 't0',
  runId: 0,
  runUrl: 'https://github.com/nerima-games/mc-host-web/actions/runs/0',
  commit: context.commit,
  version: packageVersion,
  startedAt: new Date(Math.min(...results.map((entry) => entry.mtime))).toISOString(),
  finishedAt: new Date(Math.max(...results.map((entry) => entry.mtime))).toISOString(),
  environment: {
    tier: 'T0',
    browser: `chromium ${context.browserVersion}; machine ${context.machine}; load1 ${context.load1.toFixed(1)}`,
    renderer: context.renderer,
  },
  stateChangingQaCommands: soak?.value.qaStateChangingCommands ?? 0,
  checks,
}
writeFileSync(OUTPUT, `${JSON.stringify(run, null, 2)}\n`)
process.stdout.write(`${OUTPUT}\n${checks.map((entry) => `${entry.id} ${entry.verdict} ${String(entry.value ?? '')}`).join('\n')}\n`)
