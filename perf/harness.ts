import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { hostname, loadavg } from 'node:os'
import { join } from 'node:path'

import type { Page } from '@playwright/test'

// Not under test-results/: Playwright empties its output directory at the start of every run, which would delete the previous spec's measurements.
export const RESULT_DIR: string = join(process.cwd(), 'perf-results')

/** A host with this 1-minute load cannot give comparable software-rendering numbers (plan §9.3). */
export const MAX_LOAD_1M = 30

export interface RunContext {
  readonly machine: string
  readonly commit: string
  readonly load1: number
  readonly renderer: string
  readonly browserVersion: string
}

export interface FrameStats {
  readonly frames: number
  readonly meanDtMs: number
  readonly fps: number
  readonly p50DtMs: number
  readonly p99DtMs: number
  readonly maxDtMs: number
}

export const percentile = (sorted: ReadonlyArray<number>, fraction: number): number => {
  if (sorted.length === 0) return Number.NaN
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  return sorted[Math.max(0, index)] ?? Number.NaN
}

export const frameStats = (dts: ReadonlyArray<number>): FrameStats => {
  const sorted = [...dts].sort((a, b) => a - b)
  const total = dts.reduce((sum, dt) => sum + dt, 0)
  const meanDtMs = dts.length === 0 ? Number.NaN : total / dts.length
  return {
    frames: dts.length,
    meanDtMs,
    fps: 1000 / meanDtMs,
    p50DtMs: percentile(sorted, 0.5),
    p99DtMs: percentile(sorted, 0.99),
    maxDtMs: sorted.at(-1) ?? Number.NaN,
  }
}

const run = (command: string, args: ReadonlyArray<string>): string | undefined => {
  try {
    return execFileSync(command, [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return undefined
  }
}

const readCommit = (): string =>
  process.env['PERF_COMMIT']
  ?? run('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
  ?? run('git', ['rev-parse', 'HEAD'])
  ?? 'unknown'

export const runContext = async (page: Page, browserVersion: string): Promise<RunContext> => ({
  machine: hostname(),
  commit: readCommit(),
  load1: loadavg()[0] ?? Number.NaN,
  renderer: await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return gl !== null && gl !== undefined && info !== null && info !== undefined
      ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
      : 'unknown'
  }),
  browserVersion,
})

export const writeResult = (name: string, value: unknown): void => {
  mkdirSync(RESULT_DIR, { recursive: true })
  writeFileSync(join(RESULT_DIR, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`)
}

export const sessionUrl = (sessionId: string, streamRadius?: number): string => {
  const parameters = new URLSearchParams({ session: sessionId, create: '1', name: sessionId, mode: 'survival' })
  if (streamRadius !== undefined) parameters.set('streamRadius', String(streamRadius))
  return `/?${parameters.toString()}`
}

const QA_TIMEOUT_MS = 180_000

/** A QA call is answered at a frame boundary, so a wedged page never answers; bound the wait and say so. */
export const callQa = <A>(page: Page, command: string, input: number | null = null, timeoutMs: number = QA_TIMEOUT_MS): Promise<A> =>
  Promise.race([callQaUnbounded<A>(page, command, input), new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`QA ${command} unanswered after ${String(timeoutMs)} ms`)), timeoutMs).unref()
  })])

const callQaUnbounded = <A>(page: Page, command: string, input: number | null = null): Promise<A> =>
  page.evaluate(async ({ commandName, commandInput }) => {
    const transport = (window as unknown as {
      __NERIMA_GAMES_QA__?: {
        dispatch: (ns: string, op: string, input: number | null) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
      }
    }).__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const separator = commandName.indexOf('.')
    const result = await transport.dispatch(commandName.slice(0, separator), commandName.slice(separator + 1), commandInput)
    if (result._tag === 'Failure') throw new Error(`QA command failed: ${commandName}: ${JSON.stringify(result.error)}`)
    return result.value
  }, { commandName: command, commandInput: input }) as Promise<A>

/**
 * Records the interval between game frames. The game stamps `data-frames` on
 * <body> once per frame it finishes, so an attribute observer sees exactly the
 * frames the player sees; a requestAnimationFrame loop of our own also fires
 * for callbacks the game never turned into a frame.
 */
export const startFrameRecorder = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as unknown as { __perfStamps: Array<number>; __perfObserver?: MutationObserver }
    w.__perfObserver?.disconnect()
    w.__perfStamps = [performance.now()]
    const observer = new MutationObserver(() => { w.__perfStamps.push(performance.now()) })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-frames'] })
    w.__perfObserver = observer
  })

export const stopFrameRecorder = (page: Page): Promise<Array<number>> =>
  page.evaluate(() => {
    const w = window as unknown as { __perfStamps: Array<number>; __perfObserver?: MutationObserver }
    w.__perfObserver?.disconnect()
    return w.__perfStamps.slice(1).map((stamp, index) => stamp - (w.__perfStamps[index] ?? stamp))
  })

export interface HeapReading {
  readonly usedBytes: number
}

/** Collects first (`--js-flags=--expose-gc` in the perf config) so growth means retained memory, not garbage. */
export const readHeapBytes = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const gc = (window as unknown as { gc?: () => void }).gc
    gc?.()
    const memory = performance as Performance & { memory?: { usedJSHeapSize?: number } }
    return memory.memory?.usedJSHeapSize ?? Number.NaN
  })

export const readGameFrames = (page: Page): Promise<number> =>
  page.evaluate(() => Number(document.body.getAttribute('data-frames')))

export const chunkKey = (cx: number, cz: number): string => `${String(cx)},${String(cz)}`

export const ringKeys = (centerChunkX: number, centerChunkZ: number, radius: number): Array<string> => {
  const keys: Array<string> = []
  for (let cx = centerChunkX - radius; cx <= centerChunkX + radius; cx += 1) {
    for (let cz = centerChunkZ - radius; cz <= centerChunkZ + radius; cz += 1) keys.push(chunkKey(cx, cz))
  }
  return keys
}
