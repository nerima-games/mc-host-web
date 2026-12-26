import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chromium, test, type Browser, type Page } from '@playwright/test'

import config, { E2E_BASE_URL } from '../../playwright.config'
import { deviceProfiles, profileLaunchArgs, readFrameCount } from '../helpers/device-profile'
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
    try {
      const args = profileLaunchArgs(config.use?.launchOptions?.args ?? [], profile)
      browser = await chromium.launch({ channel: 'chromium', args })
      if ('cores' in profile) {
        const affinity = await restrictCores(browser)
        values['cpuAffinity'] = affinity
        if (affinity === unavailable) throw new Error('two-core affinity unavailable')
      }
      const context = await browser.newContext({ baseURL: E2E_BASE_URL, viewport: { width: 1280, height: 720 } })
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
      page.on('pageerror', (error) => errors.push(error.message))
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
      values['sessionStartMs'] = Date.now() - started
      const progress = await page.evaluate(() => (window as unknown as { __lowspecProgress: number[] }).__lowspecProgress)
      if (progress.length > 1) values['progressStallMs'] = Math.max(...progress.slice(1).map((time, index) => time - progress[index]!))
      if ('distance' in profile) {
        await page.locator('#game-canvas[data-chunks-meshed="1089"]').waitFor({ timeout: 180_000 })
        values['columnsLoadedMs'] = Date.now() - started
      }
      await page.evaluate(() => {
        const samples: number[] = []
        const ticks: string[] = []
        let previous = performance.now()
        const frame = (now: number) => {
          samples.push(now - previous)
          ticks.push(document.body.getAttribute('data-frames') ?? '')
          previous = now
          requestAnimationFrame(frame)
        }
        Object.assign(window, { __lowspecFrames: samples, __lowspecTicks: ticks })
        requestAnimationFrame(frame)
      })
      const rssBefore = await rendererRss(browser)
      const heapBefore = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize)
      await page.locator('#game-canvas').focus()
      await page.keyboard.down('KeyW')
      await page.waitForTimeout(durationMs)
      await page.keyboard.up('KeyW')
      const sample = await page.evaluate(() => {
        const frames = (window as unknown as { __lowspecFrames: number[] }).__lowspecFrames.toSorted((a, b) => a - b)
        const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize
        const ticks = (window as unknown as { __lowspecTicks: string[] }).__lowspecTicks
        return { median: frames[Math.floor(frames.length / 2)], p99: frames[Math.floor(frames.length * 0.99)], memory, frames: frames.length, ticks }
      })
      values['frameMedianMs'] = sample.median ?? unavailable
      values['frameP99Ms'] = sample.p99 ?? unavailable
      values['heapBytes'] = { start: heapBefore ?? unavailable, end: sample.memory ?? unavailable }
      values['rendererRssBytes'] = { start: rssBefore ?? unavailable, end: await rendererRss(browser) ?? unavailable }
      values['frames'] = sample.frames
      const ticks = sample.ticks.map(readFrameCount)
      if (ticks.length > 1 && ticks.every((count) => count !== undefined)) {
        const deltas = ticks.slice(1).map((count, index) => count! - ticks[index]!)
        values['ticksPerFrame'] = {
          min: deltas.reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY),
          max: deltas.reduce((max, value) => Math.max(max, value), Number.NEGATIVE_INFINITY),
          mean: deltas.reduce((sum, value) => sum + value, 0) / deltas.length,
        }
      }
      values['errors'] = errors.length
      await context.close()
    } catch (error) {
      values['measurementError'] = String(error)
    } finally {
      if (browser !== undefined) await browser.close()
      testInfo.annotations.push({ type: 'status-value', description: JSON.stringify(values) })
    }
  })
}
