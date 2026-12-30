import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

import config, { E2E_BASE_URL } from '../../playwright.config'
import { deviceProfiles, profileLaunchArgs, readFrameCount, renderedColumnsComplete, summarizeTimings } from '../helpers/device-profile'
import { callQa } from '../helpers/qa'
import { annotateQaStateChanges, watchQaStateChanges } from '../catalog/cases/measured'
import { startGameSession } from '../helpers/session'
import { titleSettingsButton } from '../helpers/title'

const unavailable = 'unmeasurable'
const durationMs = 20 * 60_000

const allowedCpus = (): number[] => {
  const list = /^Cpus_allowed_list:\s*(.+)$/mu.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]
  if (list === undefined) return []
  return list.split(',').flatMap((part) => {
    const [first, last = first] = part.split('-').map(Number)
    if (first === undefined || last === undefined || !Number.isInteger(first) || !Number.isInteger(last)) return []
    return Array.from({ length: last - first + 1 }, (_, index) => first + index)
  })
}

const restrictCores = async (browser: Browser): Promise<string> => {
  if (process.platform !== 'linux') return unavailable
  try {
    const cpus = allowedCpus().slice(0, 2)
    if (cpus.length !== 2) return unavailable
    const cdp = await browser.newBrowserCDPSession()
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    for (const process of processInfo) execFileSync('taskset', ['-pc', cpus.join(','), String(process.id)], { stdio: 'ignore' })
    await cdp.detach()
    return cpus.join(',')
  } catch {
    return unavailable
  }
}

const rendererRss = async (browser: Browser): Promise<number | undefined> => {
  if (process.platform !== 'linux') return undefined
  try {
    const cdp = await browser.newBrowserCDPSession()
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    await cdp.detach()
    const renderers = processInfo.filter((process) => process.type === 'renderer')
    if (renderers.length === 0) return undefined
    return renderers.reduce((sum, process) => {
      const status = readFileSync(`/proc/${String(process.id)}/status`, 'utf8')
      const kib = /^VmRSS:\s+(\d+)\s+kB$/mu.exec(status)?.[1]
      if (kib === undefined) throw new Error('renderer RSS unavailable')
      return sum + Number(kib) * 1024
    }, 0)
  } catch {
    return undefined
  }
}

const cpuProbe = (page: Page): Promise<{ main: number; worker: number }> => page.evaluate(async () => {
  const work = () => {
    const start = performance.now()
    let result = 0
    for (let index = 0; index < 5_000_000; index += 1) result += Math.sqrt(index)
    return { ms: performance.now() - start, result }
  }
  const main = work().ms
  const url = URL.createObjectURL(new Blob([`onmessage = () => postMessage((${work.toString()})().ms)`], { type: 'text/javascript' }))
  try {
    const worker = new Worker(url)
    const elapsed = await new Promise<number>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<number>) => resolve(event.data)
      worker.onerror = reject
      worker.postMessage(null)
    })
    worker.terminate()
    return { main, worker: elapsed }
  } finally {
    URL.revokeObjectURL(url)
  }
})

for (const profile of deviceProfiles) {
  test(`low specification measurements ${profile.name}`, async ({ browserName }, testInfo) => {
    test.setTimeout(durationMs + 8 * 60_000)
    const values: Record<string, unknown> = {
      profile: profile.name,
      browser: browserName,
      bootMs: unavailable, progressStallMs: unavailable, tickMedianMs: unavailable, tickP95Ms: unavailable,
      ticksPerFrame: unavailable, frameMedianMs: unavailable, frameP99Ms: unavailable,
      heapBytes: unavailable, rendererRssBytes: unavailable, errors: unavailable, columnsCompleteMs: unavailable,
      cpuThrottlingOtherProcesses: unavailable,
    }
    let browser: Browser | undefined
    let context: BrowserContext | undefined
    try {
      const args = profileLaunchArgs(config.use?.launchOptions?.args ?? [], profile)
      browser = await chromium.launch({ channel: 'chromium', args })
      if ('cores' in profile) {
        const affinity = await restrictCores(browser)
        values['cpuAffinity'] = affinity
        if (affinity === unavailable) throw new Error('two-core affinity unavailable')
      }
      context = await browser.newContext({ baseURL: E2E_BASE_URL, viewport: { width: 1280, height: 720 } })
      await watchQaStateChanges(context)
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      if ('cores' in profile) await cdp.send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: profile.cores })
      if ('cpuRate' in profile) {
        try {
          await page.goto('/')
          const before = await cpuProbe(page)
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuRate })
          const after = await cpuProbe(page)
          values['cpuThrottlingOtherProcesses'] = { before, after, gpu: unavailable }
        } catch {
          values['cpuThrottlingOtherProcesses'] = unavailable
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuRate })
        }
      }
      if ('distance' in profile) {
        await page.goto('/')
        await titleSettingsButton(page).click()
        await page.locator('[data-render-distance]').fill(String(profile.distance))
        await page.locator('body[data-player-settings-persistence="saved"]').waitFor()
      }
      const errors: string[] = []
      const pageErrors: string[] = []
      page.on('pageerror', (error) => { pageErrors.push(error.message); errors.push(error.message) })
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
      await page.addInitScript(() => {
        const changes: number[] = []
        Object.assign(window, { __lowspecProgress: changes })
        let previous = ''
        const observe = () => {
          const overlay = document.querySelector('[data-screen="S04"]')
          const progress = overlay?.querySelector('progress, [role="progressbar"]')
          const value = progress?.getAttribute('value') ?? progress?.getAttribute('aria-valuenow') ?? ''
          if (value !== '' && value !== previous) {
            previous = value
            changes.push(performance.now())
          }
          requestAnimationFrame(observe)
        }
        requestAnimationFrame(observe)
      })
      const started = Date.now()
      await startGameSession(page, `lowspec-${profile.name}`, 'peaceful')
      await page.locator('body[data-mc-compose-boot="running"]').waitFor({ timeout: 180_000 })
      expect(pageErrors).toEqual([])
      values['bootMs'] = Date.now() - started
      const progress = await page.evaluate(() => (window as unknown as { __lowspecProgress: number[] }).__lowspecProgress)
      if (progress.length > 1) values['progressStallMs'] = Math.max(...progress.slice(1).map((time, index) => time - progress[index]!))
      if ('distance' in profile) {
        try {
          await expect.poll(async () => {
            const result = await callQa<{ columns: Record<string, string> }>(page, 'perf.columns')
            if (Object.values(result.columns).includes('unobservable')) throw new Error('renderer upload observation unavailable')
            return renderedColumnsComplete(result.columns, 1089)
          }, { timeout: 180_000 }).toBe(true)
          values['columnsCompleteMs'] = Date.now() - started
        } catch (error) {
          values['columnsMeasurementError'] = String(error)
          throw error
        }
      }
      await page.evaluate(() => {
        const samples: number[] = []
        const ticks: number[] = []
        const before = document.body.getAttribute('data-frames')
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (entry.name === 'host:tick') ticks.push(entry.duration)
        })
        observer.observe({ entryTypes: ['measure'] })
        let previousCount: number | undefined
        let previousTime: number | undefined
        const frame = (now: number) => {
          const raw = document.body.getAttribute('data-frames')
          const count = raw === null || raw.trim() === '' ? undefined : Number(raw)
          if (count !== undefined && Number.isSafeInteger(count) && count >= 0 && count !== previousCount) {
            if (previousTime !== undefined) samples.push(now - previousTime)
            previousCount = count
            previousTime = now
          }
          requestAnimationFrame(frame)
        }
        Object.assign(window, { __lowspecFrames: samples, __lowspecTicks: ticks, __lowspecObserver: observer, __lowspecFramesBefore: before })
        requestAnimationFrame(frame)
      })
      const rssBefore = await rendererRss(browser)
      const heapBefore = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize)
      await page.locator('#game-canvas').focus()
      await page.keyboard.down('KeyW')
      await page.waitForTimeout(durationMs)
      await page.keyboard.up('KeyW')
      const sample = await page.evaluate(() => {
        const state = window as unknown as { __lowspecFrames: number[]; __lowspecTicks: number[]; __lowspecObserver: PerformanceObserver; __lowspecFramesBefore: string | null }
        for (const entry of state.__lowspecObserver.takeRecords()) if (entry.name === 'host:tick') state.__lowspecTicks.push(entry.duration)
        state.__lowspecObserver.disconnect()
        const frames = state.__lowspecFrames.toSorted((a, b) => a - b)
        const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize
        return { median: frames[Math.floor(frames.length / 2)], p99: frames[Math.floor(frames.length * 0.99)], memory, count: document.body.getAttribute('data-frames'), before: state.__lowspecFramesBefore, ticks: state.__lowspecTicks }
      })
      const before = readFrameCount(sample.before)
      const after = readFrameCount(sample.count)
      const frameCount = before === undefined || after === undefined ? undefined : after - before
      const timings = summarizeTimings(sample.ticks, frameCount !== undefined && frameCount > 0 ? [sample.ticks.length / frameCount] : [])
      values['tickMedianMs'] = timings.median ?? unavailable
      values['tickP95Ms'] = timings.p95 ?? unavailable
      values['ticksPerFrame'] = timings.ticksPerFrame ?? unavailable
      values['frameMedianMs'] = sample.median ?? unavailable
      values['frameP99Ms'] = sample.p99 ?? unavailable
      values['heapBytes'] = { start: heapBefore ?? unavailable, end: sample.memory ?? unavailable }
      values['rendererRssBytes'] = { start: rssBefore ?? unavailable, end: await rendererRss(browser) ?? unavailable }
      values['frames'] = readFrameCount(sample.count) ?? unavailable
      values['errors'] = errors.length
      if ('distance' in profile) expect(pageErrors).toEqual([])
      if (context.pages().length === 0) throw new Error('measurement page unavailable')
    } catch (error) {
      values['measurementError'] = String(error)
      throw error
    } finally {
      if (context !== undefined && context.pages().length > 0) {
        await annotateQaStateChanges(context.pages(), testInfo.annotations)
      }
      if (browser !== undefined) await browser.close()
      testInfo.annotations.push({ type: 'status-value', description: JSON.stringify(values) })
    }
    if (!testInfo.annotations.some((note) => note.type === 'qa-state-changes')) throw new Error('QA state change count unavailable')
  })
}
