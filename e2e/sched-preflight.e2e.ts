import { execFileSync, spawn } from 'node:child_process'
import { mkdir, readFile, readdir, readlink, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { inspectRenderers, startSampler } from './helpers/sched-diagnostic'

type Thread = { tid: number; comm: string; cpu: number; wait: number; switches: number }
type Snapshot = { threads: Thread[]; errors: string[] }

const snapshot = async (pid: number): Promise<Snapshot> => {
  const threads: Thread[] = []
  const errors: string[] = []
  for (const tid of await readdir(`/proc/${pid}/task`)) {
    try {
      const [comm, stat] = await Promise.all([
        readFile(`/proc/${pid}/task/${tid}/comm`, 'utf8'),
        readFile(`/proc/${pid}/task/${tid}/schedstat`, 'utf8'),
      ])
      const values = stat.trim().split(/\s+/).map(Number)
      if (values.length !== 3 || values.some((value) => !Number.isFinite(value))) throw new Error('invalid schedstat')
      threads.push({ tid: Number(tid), comm: comm.trim(), cpu: values[0]!, wait: values[1]!, switches: values[2]! })
    } catch (error) { errors.push(`tid ${tid}: ${String(error)}`) }
  }
  return { threads, errors }
}

test('identifies the renderer and validates schedstat counters', async ({ page }) => {
  const record: Record<string, unknown> = {}
  const issues: string[] = []
  const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try { return await fn() } catch (error) { issues.push(`${name}: ${String(error)}`); return undefined }
  }
  try {
    await attempt('navigation', () => page.goto('about:blank'))
    const env = {
      selfPid: process.pid,
      pidNamespace: await attempt('self PID namespace', () => readlink('/proc/self/ns/pid')),
      initPidNamespace: await attempt('init PID namespace', () => readlink('/proc/1/ns/pid')),
      selfSchedstat: await attempt('self schedstat', () => readFile('/proc/thread-self/schedstat', 'utf8')),
      schedStatsEnabled: await readFile('/proc/sys/kernel/sched_schedstats', 'utf8').catch(() => 'unavailable'),
      tasksetVersion: await attempt('taskset', async () => execFileSync('taskset', ['--version'], { encoding: 'utf8' }).trim()),
    }
    record['environment'] = env
    const discovery = await attempt('renderer discovery', inspectRenderers)
    record['discovery'] = discovery
    if (discovery !== undefined) {
      issues.push(...discovery.issues)
      if (discovery.browsers.length !== 1) issues.push(`browser count ${discovery.browsers.length}`)
      if (discovery.renderers.length !== 1) issues.push(`renderer count ${discovery.renderers.length}`)
      for (const candidate of discovery.renderers) {
        if (env.pidNamespace !== undefined && candidate.pidNamespace !== env.pidNamespace) issues.push(`PID ${candidate.pid}: PID namespace mismatch`)
        const external = await attempt(`PID ${candidate.pid} external proc read`, async () => JSON.parse(execFileSync('python3', ['-c',
          'import json,os,sys; p=sys.argv[1]; print(json.dumps({"namespace":os.readlink("/proc/self/ns/pid"),"schedstat":open("/proc/"+p+"/task/"+p+"/schedstat").read()}))', String(candidate.pid)], { encoding: 'utf8' })) as { namespace: string; schedstat: string })
        record[`external-${candidate.pid}`] = external
        if (external !== undefined && env.pidNamespace !== undefined && external.namespace !== env.pidNamespace) issues.push(`PID ${candidate.pid}: sampler PID namespace mismatch`)
        await attempt(`PID ${candidate.pid} sampler`, async () => {
          const sampler = startSampler(candidate.pid)
          try {
            await sampler.ready
            await page.waitForTimeout(250)
          } finally { sampler.child.stdin.end('\n') }
          const sample = await sampler.output
          record[`sampler-${candidate.pid}`] = sample
          if (sample.error !== null || sample.pid !== candidate.pid || sample.tid !== candidate.tid || sample.startTime !== candidate.startTime || sample.samples.length < 2) issues.push(`PID ${candidate.pid}: sampler identity or sample error`)
          if (sample.samples.some((item, index) => index > 0 && (item.before < sample.samples[index - 1]!.after || item.cpu < sample.samples[index - 1]!.cpu || item.wait < sample.samples[index - 1]!.wait))) issues.push(`PID ${candidate.pid}: sampler counters or clock reversed`)
        })
      }
    }
    const before: Record<string, Snapshot> = {}
    const afterBusy: Record<string, Snapshot> = {}
    const afterSleep: Record<string, Snapshot> = {}
    for (const candidate of discovery?.renderers ?? []) {
      const value = await attempt(`PID ${candidate.pid} before snapshot`, () => snapshot(candidate.pid))
      if (value !== undefined) before[String(candidate.pid)] = value
    }
    record['beforeBusy'] = before
    await attempt('busy page', () => page.evaluate(() => { const until = performance.now() + 700; while (performance.now() < until) {} }))
    for (const candidate of discovery?.renderers ?? []) {
      const value = await attempt(`PID ${candidate.pid} after busy snapshot`, () => snapshot(candidate.pid))
      if (value !== undefined) afterBusy[String(candidate.pid)] = value
    }
    record['afterBusy'] = afterBusy
    await attempt('sleep page', () => page.waitForTimeout(700))
    for (const candidate of discovery?.renderers ?? []) {
      const value = await attempt(`PID ${candidate.pid} after sleep snapshot`, () => snapshot(candidate.pid))
      if (value !== undefined) afterSleep[String(candidate.pid)] = value
      const a = before[String(candidate.pid)]
      const b = afterBusy[String(candidate.pid)]
      const c = afterSleep[String(candidate.pid)]
      if (a === undefined || b === undefined || c === undefined) continue
      for (const [label, snap] of [['before', a], ['busy', b], ['sleep', c]] as const) {
        if (snap.errors.length > 0) issues.push(`PID ${candidate.pid} ${label}: ${snap.errors.join('; ')}`)
      }
      const deltas = a.threads.map((thread) => {
        const end = b.threads.find((item) => item.tid === thread.tid)
        return { tid: thread.tid, comm: thread.comm, cpu: end === undefined ? null : end.cpu - thread.cpu, wait: end === undefined ? null : end.wait - thread.wait }
      })
      record[`busyDeltas-${candidate.pid}`] = deltas
      const main = deltas.find((item) => item.tid === candidate.tid)?.cpu
      const other = deltas.filter((item) => item.tid !== candidate.tid)
      const sleepStart = b.threads.find((item) => item.tid === candidate.tid)?.cpu
      const sleepEnd = c.threads.find((item) => item.tid === candidate.tid)?.cpu
      if (main === undefined || main === null || main < 100_000_000) issues.push(`PID ${candidate.pid}: main busy CPU increment insufficient`)
      if (other.length === 0 || other.some((item) => item.cpu === null || item.cpu < 0 || main == null || item.cpu >= main / 2)) issues.push(`PID ${candidate.pid}: other thread comparison failed`)
      if (sleepStart === undefined || sleepEnd === undefined || main == null || sleepEnd - sleepStart < 0 || sleepEnd - sleepStart >= main / 2) issues.push(`PID ${candidate.pid}: sleep CPU comparison failed`)
    }
    record['afterSleep'] = afterSleep
    if (discovery?.renderers.length === 1) {
      const pid = discovery.renderers[0]!.pid
      await attempt('runqueue contention', async () => {
        const cpu = Number(execFileSync('python3', ['-c', `import os;print(min(os.sched_getaffinity(${pid})))`], { encoding: 'utf8' }).trim())
        execFileSync('taskset', ['-pc', String(cpu), String(pid)])
        const contender = spawn('taskset', ['-c', String(cpu), 'python3', '-c', 'import time\nt=time.monotonic()+2\nwhile time.monotonic()<t: pass'], { stdio: 'ignore' })
        try {
          await page.waitForTimeout(100)
          const a = await snapshot(pid)
          await page.evaluate(() => { const until = performance.now() + 900; while (performance.now() < until) {} })
          const b = await snapshot(pid)
          const start = a.threads.find((item) => item.tid === pid)?.wait
          const end = b.threads.find((item) => item.tid === pid)?.wait
          record['contention'] = { cpu, before: a, after: b, runqueueNs: start === undefined || end === undefined ? null : end - start }
          if (start === undefined || end === undefined || end - start <= 10_000_000) issues.push('runqueue increment insufficient')
        } finally {
          if (contender.exitCode === null && contender.signalCode === null) contender.kill()
          await new Promise<void>((resolve) => { if (contender.exitCode !== null || contender.signalCode !== null) resolve(); else contender.once('close', () => resolve()) })
        }
      })
    }
    record['afterDiscovery'] = await attempt('final renderer discovery', inspectRenderers)
    const after = record['afterDiscovery'] as typeof discovery
    if (discovery !== undefined && after !== undefined && JSON.stringify(discovery) !== JSON.stringify(after)) issues.push('renderer identity changed')
  } finally {
    record['issues'] = issues
    await mkdir('diagnostic-results', { recursive: true })
    await writeFile('diagnostic-results/preflight.json', JSON.stringify(record, null, 2))
  }
  expect(issues).toEqual([])
})
