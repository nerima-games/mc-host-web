import { execFileSync, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { candidates } from './helpers/sched-diagnostic'

const counters = async (pid: number): Promise<number[]> => (await readFile(`/proc/${pid}/task/${pid}/schedstat`, 'utf8')).trim().split(/\s+/).map(Number)

test('identifies the renderer and validates schedstat counters', async ({ page }) => {
  const record: Record<string, unknown> = {}
  try {
    await page.goto('about:blank')
    const before = await candidates()
    record['candidates'] = before
    expect(before).toHaveLength(1)
    const pid = before[0]!.pid
    const s0 = await counters(pid)
    await page.evaluate(() => { const until = performance.now() + 700; while (performance.now() < until) {} })
    const s1 = await counters(pid)
    await page.waitForTimeout(700)
    const s2 = await counters(pid)
    const busy = s1[0]! - s0[0]!
    const sleep = s2[0]! - s1[0]!
    record['busyCpuNs'] = busy
    record['sleepCpuNs'] = sleep
    expect(busy).toBeGreaterThan(100_000_000)
    expect(sleep).toBeLessThan(busy / 2)
    const cpu = Number(execFileSync('python3', ['-c', `import os;print(min(os.sched_getaffinity(${pid})))`], { encoding: 'utf8' }).trim())
    execFileSync('taskset', ['-pc', String(cpu), String(pid)])
    const contender = spawn('taskset', ['-c', String(cpu), 'python3', '-c', 'import time\nt=time.monotonic()+2\nwhile time.monotonic()<t: pass'], { stdio: 'ignore' })
    try {
      await page.waitForTimeout(100)
      const s3 = await counters(pid)
      await page.evaluate(() => { const until = performance.now() + 900; while (performance.now() < until) {} })
      const s4 = await counters(pid)
      record['contentionCpu'] = cpu
      record['runqueueNs'] = s4[1]! - s3[1]!
      expect(s4[1]! - s3[1]!).toBeGreaterThan(10_000_000)
    } finally {
      if (contender.exitCode === null) contender.kill()
      await new Promise<void>((resolve) => { if (contender.exitCode !== null) resolve(); else contender.once('close', () => resolve()) })
    }
    const after = await candidates()
    record['after'] = after
    expect(after).toEqual(before)
  } finally {
    await mkdir('diagnostic-results', { recursive: true })
    await writeFile('diagnostic-results/preflight.json', JSON.stringify(record, null, 2))
  }
})
