import { execFile } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { Page, TestInfo } from '@playwright/test'

const exec = promisify(execFile)
type Proc = { pid: number; ppid: number }
type Clock = { before: number; page: number; after: number }
type Sample = { pid: number; tid: number; beforeNs: string; afterNs: string; wallBefore: number; wallAfter: number; comm?: string; startTime?: string; schedstat?: string[]; error?: string }
type Capture = { root: number; processes: Record<string, unknown>; rounds: { beforeNs: string; afterNs: string; wallBefore: number; wallAfter: number; processes: Proc[]; errors: string[] }[]; samples: Sample[] }

const ns = (): string => process.hrtime.bigint().toString()

export const descendants = async (): Promise<Proc[]> => {
  const { stdout } = await exec('ps', ['-eo', 'pid=,ppid='])
  const rows = stdout.trim().split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s*$/.exec(line))
    .filter((row): row is RegExpExecArray => row !== null).map((row) => ({ pid: Number(row[1]), ppid: Number(row[2]) }))
  const tree = new Set([process.pid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) if (tree.has(row.ppid) && !tree.has(row.pid)) { tree.add(row.pid); changed = true }
  }
  return rows.filter((row) => row.pid !== process.pid && tree.has(row.pid))
}

export class AllThreadSampler {
  readonly capture: Capture = { root: process.pid, processes: {}, rounds: [], samples: [] }
  private active = false
  private pending: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  private async sample(): Promise<void> {
    const round = { beforeNs: ns(), afterNs: '', wallBefore: Date.now(), wallAfter: 0, processes: [] as Proc[], errors: [] as string[] }
    try {
      round.processes = await descendants()
      await Promise.all(round.processes.map(async ({ pid, ppid }) => {
        if (this.capture.processes[String(pid)] === undefined) {
          try {
            const cmdline = await readFile(`/proc/${pid}/cmdline`)
            this.capture.processes[String(pid)] = { pid, ppid, cmdlineBase64: cmdline.toString('base64') }
          } catch (error) { this.capture.processes[String(pid)] = { pid, ppid, cmdlineError: String(error) } }
        }
        let tids: string[]
        try { tids = await readdir(`/proc/${pid}/task`) } catch (error) { round.errors.push(`PID ${pid}: ${String(error)}`); return }
        await Promise.all(tids.map(async (value) => {
          const tid = Number(value)
          const entry: Sample = { pid, tid, beforeNs: ns(), afterNs: '', wallBefore: Date.now(), wallAfter: 0 }
          try {
            const [comm, schedstat, stat] = await Promise.all([
              readFile(`/proc/${pid}/task/${tid}/comm`, 'utf8'),
              readFile(`/proc/${pid}/task/${tid}/schedstat`, 'utf8'),
              readFile(`/proc/${pid}/task/${tid}/stat`, 'utf8'),
            ])
            const values = schedstat.trim().split(/\s+/)
            if (values.length !== 3 || values.some((item) => !/^\d+$/.test(item))) throw new Error('invalid schedstat')
            entry.comm = comm.trim()
            entry.schedstat = values
            const startTime = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]
            if (startTime === undefined) throw new Error('missing thread starttime')
            entry.startTime = startTime
          } catch (error) { entry.error = String(error) }
          entry.wallAfter = Date.now()
          entry.afterNs = ns()
          this.capture.samples.push(entry)
        }))
      }))
    } catch (error) { round.errors.push(String(error)) }
    round.wallAfter = Date.now()
    round.afterNs = ns()
    this.capture.rounds.push(round)
  }

  async start(): Promise<void> {
    this.active = true
    await this.sample()
    const schedule = (): void => {
      if (!this.active) return
      const last = this.capture.rounds.at(-1)
      const elapsed = last === undefined ? 0 : Number(process.hrtime.bigint() - BigInt(last.beforeNs)) / 1_000_000
      this.timer = setTimeout(() => {
        this.pending = this.sample().then(schedule)
      }, Math.max(0, 100 - elapsed))
    }
    schedule()
  }

  async stop(): Promise<Capture> {
    this.active = false
    if (this.timer !== undefined) clearTimeout(this.timer)
    await this.pending
    await this.sample()
    return this.capture
  }
}

const clock = async (page: Page): Promise<Clock[]> => {
  const result: Clock[] = []
  for (let i = 0; i < 3; i++) {
    const before = Date.now()
    const value = await page.evaluate(() => performance.timeOrigin + performance.now())
    const after = Date.now()
    result.push({ before, page: value, after })
  }
  return result
}

let running: { sampler: AllThreadSampler; before: Clock[] } | undefined

export const installFrameMarks = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const target = globalThis as typeof globalThis & { __s04Frames: number[]; __s04Marking: boolean; __s04FrameMark: () => void }
    target.__s04Frames = []
    target.__s04Marking = false
    target.__s04FrameMark = () => { if (target.__s04Marking) target.__s04Frames.push(performance.timeOrigin + performance.now()) }
  })
}

export const beginWindow = async (page: Page): Promise<void> => {
  const before = await clock(page)
  const sampler = new AllThreadSampler()
  running = { sampler, before }
  await sampler.start()
  await page.evaluate(() => { (globalThis as typeof globalThis & { __s04Marking: boolean }).__s04Marking = true })
}

export const endWindow = async (page: Page): Promise<unknown> => {
  const current = running
  running = undefined
  if (current === undefined) throw new Error('sampler not started')
  let frames: number[] = []
  let after: Clock[] = []
  let error: string | null = null
  try {
    frames = await page.evaluate(() => {
      const target = globalThis as typeof globalThis & { __s04Marking: boolean; __s04Frames: number[] }
      target.__s04Marking = false
      return target.__s04Frames
    })
    after = await clock(page)
  } catch (cause) { error = String(cause) }
  const capture = await current.sampler.stop()
  return { before: current.before, after, frames, capture, error }
}

export const finishIfRunning = async (page: Page): Promise<unknown> => running === undefined ? null : endWindow(page)

export const writeTrial = async (testInfo: TestInfo, result: unknown): Promise<void> => {
  await mkdir('diagnostic-results', { recursive: true })
  await writeFile(`diagnostic-results/trial-${process.env['S04_TRIAL'] ?? 'unknown'}.json`, JSON.stringify({ status: testInfo.status, result }))
}
