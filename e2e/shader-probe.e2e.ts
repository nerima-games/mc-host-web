/**
 * mc-render's generated GLSL, compiled by a real GL driver.
 *
 * ---------------------------------------------------------------------------
 * THE GAP THIS CLOSES
 * ---------------------------------------------------------------------------
 *
 * Three shader sources landed in mc-render, each generated from domain
 * constants and each covered by a Node suite that asserts things about the
 * resulting STRING. Every one of those files' headers says the same sentence —
 * "no GLSL is compiled in this repository ... mc-compose's Playwright run is
 * where the source is actually compiled" — and until this file existed, that
 * sentence pointed at nothing. The sources had been tested thoroughly and
 * never once compiled.
 *
 * A shader defect does not throw. three logs the driver's error through
 * `console.error` and carries on with a broken program, so the symptom in a
 * browser is a blank canvas and the symptom in CI is nothing at all. That is
 * precisely the class of failure `docs/testing.md` §1 says to name rather than
 * to cover with a weaker test, and this is the naming.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT DOES NOT ASSERT
 * ---------------------------------------------------------------------------
 *
 * That anything LOOKS right. A shader that compiles, links and renders the
 * world uniformly black passes this. Pixel assertions need a reference image
 * and a world on the page; this says the programs are valid and their
 * attributes and uniforms resolve, which is the half that currently has no
 * check anywhere.
 */
import { expect, type Page, type TestInfo } from '@playwright/test'
import { QUALITY_PRESETS } from '@nerima-games/mc-render'
import type { GpuObservation } from '../apps/web/entrypoints/host-frame-metrics'
import type { PerfGraphics } from '../apps/web/qa-perf'
import { E2E_DEV_BASE_URL } from '../playwright.config'
import { test } from './catalog/cases/measured'
import { changeGraphics, chooseGraphics, waitForFrames } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { startWorld, travel } from './helpers/world'

test.describe('mc-render shaders against a real GL driver', () => {
  test('all three generated shaders compile and link', async ({ page }) => {
    const consoleErrors: Array<string> = []
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text())
      }
    })

    await page.goto(`${E2E_DEV_BASE_URL}/apps/shader-probe/index.html`)

    // The probe sets this only after all three have been through three's
    // compiler. Waiting on the attribute rather than on a timeout means a
    // probe that never finished fails as a timeout naming this locator.
    await expect(page.locator('body')).toHaveAttribute('data-shader-probe', 'passed', {
      timeout: 30_000,
    })

    // Derived from the probe's own count rather than hard-coded to 3, so that
    // adding a fourth shader without adding it to the probe cannot pass here.
    const total = await page.locator('body').getAttribute('data-shader-probe-total')
    const compiled = await page.locator('body').getAttribute('data-shader-probe-compiled')

    expect(compiled).toBe(total)
    expect(Number(total)).toBeGreaterThanOrEqual(3)

    // The report is in the DOM so a human sees what the test saw.
    await expect(page.locator('#probe-report')).toContainText('OK    chunk')
    await expect(page.locator('#probe-report')).toContainText('OK    water')
    await expect(page.locator('#probe-report')).toContainText('OK    particle')

    // No shader error reached the console by any other route. three's
    // `checkShaderErrors` path is intercepted inside the probe; this catches a
    // driver complaint raised outside that window.
    const shaderErrors = consoleErrors.filter((text) => /shader|program|GLSL/i.test(text))
    expect(shaderErrors).toStrictEqual([])
  })
})

const TIMER_EXTENSION = 'EXT_disjoint_timer_query_webgl2'

const hasTimer = (page: Page): Promise<boolean> => page.evaluate((extension) => {
  const context = document.createElement('canvas').getContext('webgl2')
  if (context === null) throw new Error('the browser made no WebGL2 context')
  const timer = context.getExtension(extension)
  if (context.isContextLost()) throw new Error('the WebGL2 context was lost, so it cannot tell whether the timer exists')
  return timer !== null
}, TIMER_EXTENSION)

test.describe('GPU time of the game\'s own draw', { tag: ['@ledger:perf/fr-0.1'] }, () => {
  test('is measured where the driver has the timer', async ({ page, browserName }) => {
    if (browserName !== 'chromium' && !await hasTimer(page)) {
      const reason = 'GPU time: the browser has no timer extension'
      test.info().annotations.push({ type: 'unmeasured', description: reason })
      test.skip(true, reason)
    }
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await expect.poll(async () => (await callQa<GpuObservation>(page, 'perf.gpu')).gpuMs, { timeout: 15_000 }).toBeGreaterThan(0)
    expect((await callQa<GpuObservation>(page, 'perf.gpu')).timerAvailable).toBe(true)
    await page.locator('#game-canvas').focus()
    await page.keyboard.press('F3')
    await expect(page.locator('[data-mx-ui="debug-overlay"]')).toContainText(/(?:GPU time|GPU 時間): \d/)
  })

  test('is reported as unavailable, not as zero, where the driver lacks it', async ({ page }) => {
    await page.addInitScript((extension) => {
      const getExtension = WebGL2RenderingContext.prototype.getExtension
      WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string): unknown {
        return name === extension ? null : Reflect.apply(getExtension, this, [name])
      } as typeof getExtension
    }, TIMER_EXTENSION)
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    const frames = Number(await page.locator('body').getAttribute('data-frames'))
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(frames + 5)
    expect(await callQa<GpuObservation>(page, 'perf.gpu')).toMatchObject({ timerAvailable: false, gpuMs: null })
    await page.locator('#game-canvas').focus()
    await page.keyboard.press('F3')
    const overlay = page.locator('[data-mx-ui="debug-overlay"]')
    await expect(overlay).toContainText(/(?:GPU timing supported|GPU 時間計測): (?:No|いいえ)/)
    await expect(overlay).toContainText(/(?:GPU time|GPU 時間): (?:None|なし)/)
  })
})

test.describe('post-processing of the game\'s own draw', () => {
  // Software WebGL runs the full effects slowly, so the picture is small and the waits are long.
  const EFFECTS_MS = 90_000
  test.use({ viewport: { width: 640, height: 360 } })

  /** Mean colour of the ground ahead, left of the arm and above the hotbar. */
  const groundColor = async (page: Page, testInfo: TestInfo, name: string): Promise<ReadonlyArray<number>> => {
    await waitForFrames(page, 3, EFFECTS_MS)
    const body = await page.screenshot({ scale: 'css' })
    await testInfo.attach(name, { body, contentType: 'image/png' })
    return page.evaluate(async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
      const picture = document.createElement('canvas')
      picture.width = 160
      picture.height = 70
      const context = picture.getContext('2d')!
      context.drawImage(bitmap, 160, 200, 160, 70, 0, 0, 160, 70)
      const { data } = context.getImageData(0, 0, 160, 70)
      return [0, 1, 2].map((channel) => {
        let sum = 0
        for (let index = channel; index < data.length; index += 4) sum += data[index]!
        return sum / (data.length / 4)
      })
    }, [...body])
  }

  test('the preset decides the effects, which share one composite pass and keep the colours', {
    tag: ['@ledger:perf/fr-4.3', '@ledger:ux/graphics-presets-adaptive'],
  }, async ({ page }, testInfo) => {
    test.setTimeout(5 * EFFECTS_MS)
    const consoleErrors: Array<string> = []
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    const drawn = async (): Promise<unknown> => {
      const { preset, effects } = await callQa<PerfGraphics>(page, 'perf.graphics')
      return { preset, passes: effects.map(({ pass }) => pass), composite: effects.find(({ pass }) => pass === 'composite')?.effects.toSorted() }
    }

    await chooseGraphics(page, { quality: 'low', adaptive: false })
    await startWorld(page, `effects-${crypto.randomUUID()}`)
    // Dark grass shows a wrong colour conversion best.
    await travel(page, { x: 264, z: -56 })
    await waitForFrames(page, 30, EFFECTS_MS)
    expect(await drawn()).toEqual({ preset: 'low', passes: [], composite: undefined })
    const plain = await groundColor(page, testInfo, 'low')

    for (const [quality, composite] of [['high', ['bloom']], ['ultra', ['bloom', 'bokeh']]] as const) {
      await changeGraphics(page, { quality })
      await expect.poll(drawn, { timeout: EFFECTS_MS, message: quality })
        .toEqual({ preset: quality, passes: ['gtao', 'composite', 'smaa'], composite })
      const color = await groundColor(page, testInfo, quality)
      // Converting the terrain once too often moves a channel by about 60.
      for (const [channel, value] of color.entries()) expect(Math.abs(value - plain[channel]!), `${quality} channel ${channel}`).toBeLessThan(24)
    }

    await changeGraphics(page, { quality: 'low' })
    await expect.poll(drawn, { timeout: EFFECTS_MS }).toEqual({ preset: 'low', passes: [], composite: undefined })
    expect(consoleErrors.filter((text) => /shader|program|GLSL|GL_INVALID/iu.test(text))).toEqual([])
  })

  test('water is refracted only where it covers enough of the screen', { tag: ['@ledger:perf/fr-4.4'] }, async ({ page }, testInfo) => {
    test.setTimeout(5 * EFFECTS_MS)
    const minimum = QUALITY_PRESETS.high.refractionMinScreenRatio
    const refraction = async (): Promise<NonNullable<PerfGraphics['refraction']>> => {
      const { refraction: report } = await callQa<PerfGraphics>(page, 'perf.graphics')
      return report ?? { captured: false, screenRatio: Number.NaN, visibleMeshCount: 0 }
    }

    await chooseGraphics(page, { quality: 'low', adaptive: false })
    await startWorld(page, `refraction-${crypto.randomUUID()}`)
    await travel(page, { x: 8, z: 8 })
    await waitForFrames(page, 30, EFFECTS_MS)
    await changeGraphics(page, { quality: 'high' })
    await expect.poll(async () => (await refraction()).captured, { timeout: EFFECTS_MS }).toBe(true)
    expect((await refraction()).screenRatio).toBeGreaterThanOrEqual(minimum)
    await testInfo.attach('ocean', { body: await page.screenshot(), contentType: 'image/png' })

    await travel(page, { x: -248, z: -120 })
    await expect.poll(async () => (await refraction()).screenRatio, { timeout: EFFECTS_MS }).toBeLessThan(minimum)
    for (let sample = 0; sample < 4; sample += 1) {
      await waitForFrames(page, 1, EFFECTS_MS)
      expect(await refraction()).toMatchObject({ captured: false })
    }
  })
})
