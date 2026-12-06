import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { AllThreadSampler, descendants } from './helpers/sched-diagnostic'

test('records process and thread samples during controls', async ({ page }) => {
  const sampler = new AllThreadSampler()
  const phases: Record<string, unknown> = {}
  let capture: Awaited<ReturnType<AllThreadSampler['stop']>> | undefined
  try {
    await page.goto('about:blank')
    await sampler.start()
    phases['busyStart'] = Date.now()
    await page.evaluate(() => { const until = performance.now() + 1000; while (performance.now() < until) {} })
    phases['busyEnd'] = Date.now()
    phases['sleepStart'] = Date.now()
    await page.waitForTimeout(1000)
    phases['sleepEnd'] = Date.now()
    const cpu = Number(execFileSync('python3', ['-c', 'import os; print(min(os.sched_getaffinity(0)))'], { encoding: 'utf8' }).trim())
    const affinity: Record<string, string> = {}
    for (const item of await descendants()) {
      try { affinity[String(item.pid)] = execFileSync('taskset', ['-apc', String(cpu), String(item.pid)], { encoding: 'utf8' }) }
      catch (error) { affinity[String(item.pid)] = String(error) }
    }
    phases['affinity'] = { cpu, processes: affinity }
    const contender = spawn('taskset', ['-c', String(cpu), 'python3', '-c', 'import time\nt=time.monotonic()+3\nwhile time.monotonic()<t: pass'], { stdio: 'ignore' })
    try {
      await page.waitForTimeout(200)
      phases['contentionStart'] = Date.now()
      await page.evaluate(() => { const until = performance.now() + 1200; while (performance.now() < until) {} })
      phases['contentionEnd'] = Date.now()
    } finally {
      if (contender.exitCode === null && contender.signalCode === null) contender.kill()
      await new Promise<void>((resolve) => { if (contender.exitCode !== null || contender.signalCode !== null) resolve(); else contender.once('close', () => resolve()) })
    }
  } catch (error) {
    phases['error'] = String(error)
  } finally {
    capture = await sampler.stop()
    await mkdir('diagnostic-results', { recursive: true })
    await writeFile('diagnostic-results/preflight.json', JSON.stringify({ phases, capture }))
  }
  expect(capture.rounds.some((round) => round.processes.length > 0)).toBe(true)
  expect(capture.samples.some((sample) => sample.schedstat !== undefined)).toBe(true)
  for (const round of capture.rounds) expect(BigInt(round.afterNs) >= BigInt(round.beforeNs)).toBe(true)
  for (const sample of capture.samples) expect(BigInt(sample.afterNs) >= BigInt(sample.beforeNs)).toBe(true)
  for (let i = 1; i < capture.rounds.length; i++) expect(BigInt(capture.rounds[i]!.beforeNs) >= BigInt(capture.rounds[i - 1]!.afterNs)).toBe(true)
})
