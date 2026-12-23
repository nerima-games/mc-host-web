import { expect, type Page, type TestInfo } from '@playwright/test'

import { test } from '../cases/measured'
import { lockPointer } from '../../drivers/input'
import { startGameSession } from '../../helpers/session'
import { E2E_BASE_URL } from '../../../playwright.config'

/**
 * Catalog stream S17: sensory proxies. A row without an agreed threshold has no
 * automatic verdict, so its test records the measurement and ends as skipped
 * (not-run). Only the 44px touch target rule of sensory/09 can fail a row.
 */

type Sample = { t: number; x: number; y: number; z: number; yaw: number; pitch: number }
type Recorder = { samples: Sample[]; inputs: { type: string; t: number; sample: number }[] }
type RecorderWindow = Window & { __s17?: Recorder }

/** One read-only pose sample per animation frame, plus the time of each key and mouse input. */
const installRecorder = (): void => {
  const recorder: Recorder = { samples: [], inputs: [] }
  ;(window as RecorderWindow).__s17 = recorder
  const stamp = (event: Event): void => {
    recorder.inputs.push({ type: event.type, t: performance.now(), sample: recorder.samples.length })
  }
  addEventListener('keydown', stamp, true)
  addEventListener('mousemove', stamp, true)
  let reading = false
  const tick = (): void => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport !== undefined && !reading) {
      reading = true
      transport.dispatch('gameplay', 'snapshot', null).then((result) => {
        if (result._tag === 'Failure') return
        const { pose } = result.value as { pose: { feetPosition: { x: number; y: number; z: number }; yawRadians: number; pitchRadians: number } }
        recorder.samples.push({ t: performance.now(), ...pose.feetPosition, yaw: pose.yawRadians, pitch: pose.pitchRadians })
      }).finally(() => {
        reading = false
      })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

const recording = (page: Page): Promise<Recorder> => page.evaluate(() => {
  const recorder = (window as RecorderWindow).__s17
  if (recorder === undefined) throw new Error('the recorder is not installed')
  return recorder
})

const reset = (page: Page): Promise<void> => page.evaluate(() => {
  const recorder = (window as RecorderWindow).__s17
  recorder?.samples.splice(0)
  recorder?.inputs.splice(0)
})

const play = async (page: Page, sessionId: string): Promise<void> => {
  await page.addInitScript(installRecorder)
  await startGameSession(page, sessionId)
  await lockPointer(page)
  await page.waitForTimeout(3_000)
  await reset(page)
}

const record = async (testInfo: TestInfo, name: string, measures: unknown): Promise<void> => {
  await testInfo.attach(name, { contentType: 'application/json', body: JSON.stringify(measures) })
}

const UNRESOLVED = 'measured and attached; no agreed threshold, so no verdict'

test('sensory 01: response to input', { tag: '@catalog:sensory/01' }, async ({ page }, testInfo) => {
  await play(page, 's17-response')
  const keys: Array<{ frames: number; ms: number }> = []
  for (let trial = 0; trial < 10; trial += 1) {
    await reset(page)
    await page.keyboard.down(trial % 2 === 0 ? 'KeyW' : 'KeyS')
    await page.waitForTimeout(500)
    await page.keyboard.up(trial % 2 === 0 ? 'KeyW' : 'KeyS')
    const { samples, inputs } = await recording(page)
    const input = inputs.find(({ type }) => type === 'keydown')
    const origin = input === undefined ? undefined : samples[Math.max(0, input.sample - 1)]
    if (input !== undefined && origin !== undefined) {
      const moved = samples.findIndex((sample, index) => index >= input.sample && Math.hypot(sample.x - origin.x, sample.z - origin.z) > 0.001)
      if (moved >= 0) keys.push({ frames: moved - input.sample + 1, ms: samples[moved]!.t - input.t })
    }
    await page.waitForTimeout(500)
  }
  await page.mouse.move(640, 360)
  await page.waitForTimeout(200)
  await reset(page)
  await page.mouse.move(740, 360)
  await page.waitForTimeout(500)
  const { samples } = await recording(page)
  const radiansPerPixel = samples.length < 2 ? null : Math.abs(samples.at(-1)!.yaw - samples[0]!.yaw) / 100
  await record(testInfo, 'response', { keys, radiansPerPixel })
  expect(keys.length, 'no key press changed the pose').toBeGreaterThan(0)
  test.skip(true, UNRESOLVED)
})

test('sensory 02: walk speed curve and jump arc', { tag: '@catalog:sensory/02' }, async ({ page }, testInfo) => {
  await play(page, 's17-movement')
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(2_000)
  await page.keyboard.up('KeyW')
  await page.waitForTimeout(1_000)
  const walk = (await recording(page)).samples
  await reset(page)
  await page.keyboard.press('Space', { delay: 100 })
  await page.waitForTimeout(1_500)
  const jump = (await recording(page)).samples
  await record(testInfo, 'movement', { walk, jump })
  expect(walk.length).toBeGreaterThan(0)
  expect(jump.length).toBeGreaterThan(0)
  test.skip(true, UNRESOLVED)
})

test('sensory 06: frame time distribution and camera angular velocity', { tag: '@catalog:sensory/06' }, async ({ page }, testInfo) => {
  await play(page, 's17-smoothness')
  for (let step = 1; step <= 100; step += 1) {
    await page.mouse.move(640 + step * 6, 360)
    await page.waitForTimeout(50)
  }
  const { samples } = await recording(page)
  const intervals = samples.slice(1).map((sample, index) => sample.t - samples[index]!.t)
  const sorted = [...intervals].sort((left, right) => left - right)
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
  await record(testInfo, 'smoothness', {
    frames: sorted.length,
    frameMs: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) },
    yawRadiansPerSecond: intervals.map((ms, index) => (samples[index + 1]!.yaw - samples[index]!.yaw) / (ms / 1000)),
  })
  expect(sorted.length).toBeGreaterThan(0)
  test.skip(true, UNRESOLVED)
})

test.describe('touch device', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } })

  test('sensory 09: touch targets are at least 44px', { tag: '@catalog:sensory/09' }, async ({ page }, testInfo) => {
    const measured: Array<{ screen: string; name: string; width: number; height: number }> = []
    const measure = async (screen: string): Promise<void> => {
      for (const control of await page.locator('button:visible, a[href]:visible, input:visible, select:visible, [role="button"]:visible').all()) {
        // A control wrapped in a label is touched through the label.
        const label = control.locator('xpath=ancestor::label[1]')
        const box = await (await label.count() > 0 ? label : control).boundingBox()
        if (box === null) continue
        const name = await control.evaluate((element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName)
        measured.push({ screen, name, width: box.width, height: box.height })
      }
    }
    await page.goto('/')
    await expect(page.locator('button:visible').first()).toBeVisible()
    await measure('title')
    await startGameSession(page, 's17-touch')
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(0)
    await measure('in game')
    const small = measured.filter(({ width, height }) => width < 44 || height < 44)
    await record(testInfo, 'touch-targets', { measured, small })
    expect(measured.length).toBeGreaterThan(0)
    expect(small, small.map((item) => `${item.screen}: ${item.name} ${String(item.width)}x${String(item.height)}`).join('\n')).toEqual([])
    test.skip(true, 'touch targets pass; contrast and font size are not judged (no axe-core dependency), so the row is unresolved')
  })
})

test('extra 15: recording of the first minute', { tag: '@catalog:extra/15' }, async ({ browser }, testInfo) => {
  const context = await browser.newContext({ baseURL: E2E_BASE_URL, recordVideo: { dir: testInfo.outputDir } })
  const page = await context.newPage()
  await page.goto('/')
  await page.waitForTimeout(60_000)
  await context.close()
  await testInfo.attach('first-minute', { contentType: 'video/webm', path: await page.video()!.path() })
  test.skip(true, 'recorded from the title screen with no input; whether a newcomer is lost has no automatic verdict')
})
