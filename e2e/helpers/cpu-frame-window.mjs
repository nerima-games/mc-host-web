import { execFile } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'

const now = () => process.hrtime.bigint().toString()
const safeCommand = (raw) => {
  const text = raw.toString('utf8').replaceAll('\0', ' ')
  const executable = (text.trim().split(/\s+/)[0] ?? '').split('/').pop()
  const type = /(?:^|\s)--type=([a-zA-Z0-9_.-]+)/.exec(text)?.[1]
  const subtype = /(?:^|\s)--utility-sub-type=([a-zA-Z0-9_.-]+)/.exec(text)?.[1]
  const hints = ['playwright', 'vite', 'mc-server', 'pnpm', 'chrome-headless-shell', 'node', 'sh'].filter((name) =>
    new RegExp(`(?:^|[\\s/])${name.replaceAll('-', '\\-')}(?:[\\s/.]|$)`).test(text))
  return { executable, type: type ?? null, subtype: subtype ?? null, hints }
}

const processList = () => new Promise((resolve, reject) => {
  const beforeNs = now()
  const child = execFile('ps', ['-eo', 'pid=,ppid='], (error, stdout) => {
    if (error) { reject(error); return }
    const rows = stdout.trim().split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s*$/.exec(line))
      .filter(Boolean).map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]) }))
    resolve({ rows, samplerChild: child.pid, beforeNs, afterNs: now() })
  })
})

export class AllThreadSampler {
  constructor(root = process.ppid) {
    this.active = false
    this.root = root
    this.capture = { root, worker: process.pid, workerParent: process.ppid, processes: {}, rounds: [], samples: [], excludedSamplerChildren: [] }
  }

  async sample() {
    const round = { beforeNs: now(), afterNs: '', processes: [], errors: [] }
    try {
      const { rows, samplerChild, beforeNs, afterNs } = await processList()
      this.capture.excludedSamplerChildren.push({ pid: samplerChild, reason: 'sampler process-list command', beforeNs, afterNs })
      const tree = new Set([this.root])
      let changed = true
      while (changed) {
        changed = false
        for (const row of rows) if (row.pid !== samplerChild && tree.has(row.ppid) && !tree.has(row.pid)) { tree.add(row.pid); changed = true }
      }
      round.processes = rows.filter((row) => tree.has(row.pid))
      await Promise.all(round.processes.map(async ({ pid, ppid }) => {
        let identity
        try { identity = { pid, ppid, ...safeCommand(await readFile(`/proc/${pid}/cmdline`)) } }
        catch (error) { identity = { pid, ppid, cmdlineError: error.code ?? String(error) } }
        const history = this.capture.processes[String(pid)] ??= []
        if (history.length === 0 || JSON.stringify(history.at(-1).identity) !== JSON.stringify(identity)) history.push({ at: now(), identity })
        let tids
        try { tids = await readdir(`/proc/${pid}/task`) } catch (error) { round.errors.push({ pid, operation: 'readdir', error: error.code ?? String(error) }); return }
        await Promise.all(tids.map(async (value) => {
          const tid = Number(value)
          const sample = { pid, tid, beforeNs: now(), afterNs: '' }
          try {
            const [comm, schedstat, stat] = await Promise.all([
              readFile(`/proc/${pid}/task/${tid}/comm`, 'utf8'),
              readFile(`/proc/${pid}/task/${tid}/schedstat`, 'utf8'),
              readFile(`/proc/${pid}/task/${tid}/stat`, 'utf8'),
            ])
            sample.comm = comm.trim()
            sample.schedstat = schedstat.trim().split(/\s+/)
            if (sample.schedstat.length !== 3 || sample.schedstat.some((item) => !/^\d+$/.test(item))) throw new Error('invalid schedstat')
            sample.startTime = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]
            if (sample.startTime === undefined) throw new Error('missing starttime')
          } catch (error) { sample.error = error.code ?? String(error) }
          sample.afterNs = now()
          this.capture.samples.push(sample)
        }))
      }))
    } catch (error) { round.errors.push({ operation: 'process-list', error: error.code ?? String(error) }) }
    round.afterNs = now()
    this.capture.rounds.push(round)
  }

  async start() {
    this.active = true
    await this.sample()
    await new Promise((resolve) => setTimeout(resolve, 100))
    await this.sample()
    const schedule = () => {
      if (!this.active) return
      const last = this.capture.rounds.at(-1)
      const elapsed = Number(process.hrtime.bigint() - BigInt(last.beforeNs)) / 1e6
      this.timer = setTimeout(() => { this.pending = this.sample().then(schedule) }, Math.max(0, 100 - elapsed))
    }
    schedule()
  }

  async stop() {
    this.active = false
    if (this.timer !== undefined) clearTimeout(this.timer)
    await this.pending
    await this.sample()
    return this.capture
  }
}

let active
let completed
export async function startCpuWindow(page) {
  const browser = page.context().browser()
  if (!browser) throw new Error('browser unavailable')
  const browserSession = await browser.newBrowserCDPSession()
  const pageSession = await page.context().newCDPSession(page)
  const processInfo = await browserSession.send('SystemInfo.getProcessInfo')
  const target = await pageSession.send('Target.getTargetInfo')
  await pageSession.detach()
  await browserSession.detach()
  const sampler = new AllThreadSampler()
  active = { sampler, browserProcesses: processInfo.processInfo, target: target.targetInfo.targetId }
  const beforeNs = now()
  const uptime = await readFile('/proc/uptime', 'utf8')
  const afterNs = now()
  active.clock = { beforeNs, afterNs, uptime: uptime.split(' ')[0] }
  await sampler.start()
  const rounds = sampler.capture.rounds
  const samples = sampler.capture.samples
  const prior = new Map()
  let monotonicCounter = false
  for (const sample of samples) {
    if (!sample.schedstat || !sample.startTime) continue
    const key = `${sample.pid}:${sample.tid}:${sample.startTime}`
    const old = prior.get(key)
    if (old && BigInt(sample.schedstat[0]) >= BigInt(old[0]) && BigInt(sample.schedstat[1]) >= BigInt(old[1]) && BigInt(sample.schedstat[2]) >= BigInt(old[2])) monotonicCounter = true
    prior.set(key, sample.schedstat)
  }
  const browserPids = processInfo.processInfo.filter((p) => p.type === 'browser').map((p) => p.id)
  active.preflight = {
    browserPids,
    rootPresent: rounds.every((round) => round.processes.some((p) => p.pid === sampler.root)),
    workerPresent: rounds.every((round) => round.processes.some((p) => p.pid === process.pid)),
    browserPresent: browserPids.length === 1 && rounds.every((round) => round.processes.some((p) => p.pid === browserPids[0])),
    schedstatMonotonic: monotonicCounter,
    clocksMonotonic: rounds.every((round, i) => BigInt(round.afterNs) >= BigInt(round.beforeNs) && (i === 0 || BigInt(round.beforeNs) >= BigInt(rounds[i - 1].afterNs))),
  }
}

export async function frameAt(page, side) {
  if (!active) throw new Error('CPU sampler not started')
  const beforeNs = now()
  const frame = Number(await page.locator('body').getAttribute('data-frames'))
  const afterNs = now()
  active[side] = { beforeNs, afterNs, frame }
  return frame
}

export async function finishCpuWindow() {
  if (!active) return completed ?? null
  const current = active
  active = undefined
  const capture = await current.sampler.stop()
  completed = { ...current, sampler: undefined, capture }
  return completed
}

export async function saveCpuTrial(testInfo, result) {
  const window = await finishCpuWindow()
  await writeFile(process.env['S04_RESULT_PATH'] ?? `diagnostic-results/trial-${process.env['S04_TRIAL'] ?? 'unknown'}.json`, JSON.stringify({ status: testInfo.status, result, window }))
  completed = undefined
}
