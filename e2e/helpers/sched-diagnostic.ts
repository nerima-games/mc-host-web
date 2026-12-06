import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, readFile, readlink, writeFile } from 'node:fs/promises'
import type { Page, TestInfo } from '@playwright/test'

type Candidate = { pid: number; tid: number; ppid: number; ancestry: number[]; startTime: string; comm: string; command: string; pidNamespace: string }
type Sample = { before: number; after: number; cpu: number; wait: number }
type Sampler = { pid: number; tid: number; startTime: string; samples: Sample[]; error: string | null }
type Clock = { a: number; b: number; p: number }
type WindowResult = { start: Candidate[]; end: Candidate[]; before: Clock[]; after: Clock[]; frames: number[]; sampler: Sampler | null; error: string | null }

const monotonic = (): number => Number(process.hrtime.bigint()) / 1_000_000

export const inspectRenderers = async (): Promise<{ browsers: number[]; observed: { pid: number; ppid: number; command: string }[]; renderers: Candidate[]; issues: string[] }> => {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).trim().split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((row): row is RegExpExecArray => row !== null)
    .map((row) => ({ pid: Number(row[1]), parent: Number(row[2]), command: row[3]! }))
  const descendants = new Set([process.pid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) if (descendants.has(row.parent) && !descendants.has(row.pid)) { descendants.add(row.pid); changed = true }
  }
  const browsers = rows.filter((row) => descendants.has(row.pid) && row.command.includes('--remote-debugging-pipe')).map((row) => row.pid)
  const browserDescendants = new Set(browsers)
  changed = true
  while (changed) {
    changed = false
    for (const row of rows) if (browserDescendants.has(row.parent) && !browserDescendants.has(row.pid)) { browserDescendants.add(row.pid); changed = true }
  }
  const renderers: Candidate[] = []
  const issues: string[] = []
  const observed = rows.filter((item) => browserDescendants.has(item.pid) && item.command.includes('--type=renderer')).map(({ pid, parent, command }) => ({ pid, ppid: parent, command }))
  for (const row of rows.filter((item) => browserDescendants.has(item.pid) && item.command.includes('--type=renderer'))) {
    try {
      const args = (await readFile(`/proc/${row.pid}/cmdline`, 'utf8')).split('\0').filter(Boolean)
      if (!args.includes('--type=renderer')) { issues.push(`PID ${row.pid}: cmdline does not contain --type=renderer`); continue }
      const stat = await readFile(`/proc/${row.pid}/stat`, 'utf8')
      const comm = (await readFile(`/proc/${row.pid}/task/${row.pid}/comm`, 'utf8')).trim()
      const pidNamespace = await readlink(`/proc/${row.pid}/ns/pid`)
      const ancestry: number[] = []
      let parent = row.parent
      while (parent !== 0 && !ancestry.includes(parent)) {
        ancestry.push(parent)
        const entry = rows.find((item) => item.pid === parent)
        if (entry === undefined) break
        parent = entry.parent
      }
      renderers.push({ pid: row.pid, tid: row.pid, ppid: row.parent, ancestry, startTime: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!, comm, command: args.join(' '), pidNamespace })
    } catch (error) { issues.push(`PID ${row.pid}: ${String(error)}`) }
  }
  return { browsers, observed, renderers, issues }
}

export const candidates = async (): Promise<Candidate[]> => {
  const result = await inspectRenderers()
  if (result.issues.length > 0 || result.browsers.length !== 1) throw new Error(`renderer discovery: ${JSON.stringify(result)}`)
  return result.renderers
}

const clock = async (page: Page): Promise<Clock[]> => {
  const result: Clock[] = []
  for (let i = 0; i < 3; i++) {
    const a = monotonic()
    const p = await page.evaluate(() => performance.now())
    const b = monotonic()
    result.push({ a, b, p })
  }
  return result
}

export const startSampler = (pid: number): { child: ChildProcessWithoutNullStreams; ready: Promise<void>; output: Promise<Sampler> } => {
  const child = spawn('python3', ['e2e/helpers/sched-sampler.py', String(pid)], { stdio: 'pipe' })
  let stdout = ''
  let stderr = ''
  let signalReady: () => void = () => {}
  const ready = new Promise<void>((resolve, reject) => {
    signalReady = resolve
    child.once('error', reject)
    child.once('close', () => { if (!stdout.includes('READY\n')) reject(new Error('sampler did not start')) })
  })
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; if (stdout.includes('READY\n')) signalReady() })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  const output = new Promise<Sampler>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => {
      if (code !== 0) reject(new Error(`sampler exited ${String(code)}: ${stderr}`))
      else { try { resolve(JSON.parse(stdout.replace(/^READY\n/, '')) as Sampler) } catch (error) { reject(error) } }
    })
  })
  return { child, ready, output }
}

let running: { start: Candidate[]; before: Clock[]; child: ChildProcessWithoutNullStreams; output: Promise<Sampler> } | undefined

export const installFrameMarks = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const target = globalThis as typeof globalThis & { __s04Frames: number[]; __s04Marking: boolean; __s04FrameMark: () => void }
    target.__s04Frames = []
    target.__s04Marking = false
    target.__s04FrameMark = () => { if (target.__s04Marking) target.__s04Frames.push(performance.now()) }
  })
}

export const beginWindow = async (page: Page): Promise<void> => {
  const start = await candidates()
  if (start.length !== 1) throw new Error(`expected one renderer, found ${start.length}`)
  const before = await clock(page)
  const sampler = startSampler(start[0]!.pid)
  running = { start, before, ...sampler }
  await sampler.ready
  await page.evaluate(() => { (globalThis as typeof globalThis & { __s04Marking: boolean }).__s04Marking = true })
}

export const endWindow = async (page: Page): Promise<WindowResult> => {
  const current = running
  running = undefined
  if (current === undefined) throw new Error('sampler not started')
  let frames: number[] = []
  let end: Candidate[] = []
  let after: Clock[] = []
  let error: string | null = null
  try {
    frames = await page.evaluate(() => {
      const target = globalThis as typeof globalThis & { __s04Marking: boolean; __s04Frames: number[] }
      target.__s04Marking = false
      return target.__s04Frames
    })
    after = await clock(page)
    end = await candidates()
  } catch (cause) { error = String(cause) }
  current.child.stdin.end('\n')
  let sampler: Sampler | null = null
  try { sampler = await current.output } catch (cause) { error = `${error ?? ''} ${String(cause)}` }
  return { start: current.start, end, before: current.before, after, frames, sampler, error }
}

export const finishIfRunning = async (page: Page): Promise<WindowResult | null> => running === undefined ? null : endWindow(page)

export const writeTrial = async (testInfo: TestInfo, result: unknown): Promise<void> => {
  await mkdir('diagnostic-results', { recursive: true })
  await writeFile(`diagnostic-results/trial-${process.env['S04_TRIAL'] ?? 'unknown'}.json`, JSON.stringify({ status: testInfo.status, result }, null, 2))
}
