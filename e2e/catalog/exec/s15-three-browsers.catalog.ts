import { existsSync } from 'node:fs'

import { chromium, devices, expect, firefox, webkit, type BrowserType, type LaunchOptions, type Page } from '@playwright/test'

import { test } from '../cases/measured'
import { observe } from '../../drivers/observe'
import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { E2E_BASE_URL } from '../../../playwright.config'

/**
 * Catalog cases t1/Z-01 to Z-03: a new survival world boots, renders, takes
 * keyboard input and survives a save and reload in each browser engine. A
 * machine without an engine installed reports that case as not-run.
 */

type Engine = { id: string; type: BrowserType; device: string; options: LaunchOptions }

const ENGINES: ReadonlyArray<Engine> = [
  // The project's Chromium channel and flags are merged into every launch unless
  // overridden: Chromium keeps them, the other engines replace them.
  { id: 'Z-01', type: chromium, device: 'Desktop Chrome', options: {} },
  // On Linux, Firefox refuses WebGL2 without a display, so it opens a window where there is one.
  { id: 'Z-02', type: firefox, device: 'Desktop Firefox', options: { channel: undefined as never, args: [], headless: process.env['DISPLAY'] === undefined, firefoxUserPrefs: { 'media.volume_scale': '0.0' } } },
  { id: 'Z-03', type: webkit, device: 'Desktop Safari', options: { channel: undefined as never, args: [] } },
]

/** Routes every connection to the speakers through a zero gain, in any engine. */
const muteAudio = (): void => {
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...rest: unknown[]) => unknown
  const silencers = new WeakMap<BaseAudioContext, GainNode>()
  AudioNode.prototype.connect = function (this: AudioNode, target: unknown, ...rest: unknown[]): unknown {
    if (!(target instanceof AudioDestinationNode)) return connect.call(this, target, ...rest)
    let silencer = silencers.get(this.context)
    if (silencer === undefined) {
      silencer = this.context.createGain()
      silencer.gain.value = 0
      connect.call(silencer, target)
      silencers.set(this.context, silencer)
    }
    connect.call(this, silencer)
    return target
  } as typeof AudioNode.prototype.connect
}

type Snapshot = { readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }

/** What a page that drew no frame says about itself, and whether the engine offers WebGL2 at all. */
const bootState = (page: Page) => page.evaluate(() => {
  const canvas = document.createElement('canvas')
  let refusal = ''
  canvas.addEventListener('webglcontextcreationerror', (event) => { refusal = (event as WebGLContextEvent).statusMessage })
  const gl = canvas.getContext('webgl2')
  return {
    boot: document.body.getAttribute('data-mc-compose-boot'),
    error: document.querySelector('[data-boot-error]')?.getAttribute('data-boot-error') ?? null,
    text: document.body.innerText.slice(0, 2_000),
    webgl2: gl === null ? `refused: ${refusal}` : String(gl.getParameter(gl.RENDERER)),
  }
})

const booted = async (page: Page, messages: readonly string[]): Promise<void> => {
  try {
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames')), { timeout: 60_000 }).toBeGreaterThan(0)
  } catch (error) {
    const state = { ...await bootState(page), messages }
    await test.info().attach('boot', { contentType: 'application/json', body: JSON.stringify(state) })
    await test.info().attach('screen', { contentType: 'image/png', body: await page.screenshot() })
    throw error
  }
}

/**
 * Saves, and tells whether the page then showed itself saved. The next movement of the
 * player marks it dirty again, as soon as one frame later, so the page itself watches.
 */
const flushed = async (page: Page): Promise<boolean> => {
  const seen = await page.evaluateHandle(() => {
    const watch = { saved: false }
    new MutationObserver(() => {
      if (document.body.getAttribute('data-session-persistence') === 'saved') watch.saved = true
    }).observe(document.body, { attributeFilter: ['data-session-persistence'] })
    return watch
  })
  await callQa(page, 'persistence.flush')
  return seen.evaluate(({ saved }) => saved)
}

const distinctColours = async (page: Page): Promise<number> => {
  const image = (await page.locator('#game-canvas').screenshot()).toString('base64')
  return page.evaluate(async (base64) => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const canvas = document.createElement('canvas')
    canvas.width = picture.width
    canvas.height = picture.height
    const context = canvas.getContext('2d')!
    context.drawImage(picture, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    const colours = new Set<number>()
    for (let i = 0; i < pixels.length; i += 4 * 97) colours.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!)
    return colours.size
  }, image)
}

for (const engine of ENGINES) {
  test(`${engine.id} boots, renders, moves and reloads in ${engine.type.name()}`, { tag: `@catalog:t1/${engine.id}` }, async () => {
    const testInfo = test.info()
    test.skip(!existsSync(engine.type.executablePath()), `${engine.type.name()} is not installed`)
    const browser = await engine.type.launch(engine.options)
    try {
      // The engine's own descriptor replaces the project's Desktop Chrome identity.
      const context = await browser.newContext({ ...devices[engine.device], baseURL: E2E_BASE_URL })
      await context.addInitScript(muteAudio)
      const page = await context.newPage()
      const errors: string[] = []
      const messages: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text().slice(0, 500)) })
      await startGameSession(page, `s15-${engine.id.toLowerCase()}`)
      await booted(page, messages)

      const frames = async () => Number(await page.locator('body').getAttribute('data-frames'))
      const before = await frames()
      await expect.poll(frames).toBeGreaterThan(before + 10)
      expect(await distinctColours(page), 'the canvas is not a flat fill').toBeGreaterThan(16)

      const start = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
      await page.locator('#game-canvas').click()
      await page.keyboard.down('KeyW')
      await expect.poll(async () => {
        const { x, z } = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
        return Math.hypot(x - start.x, z - start.z)
      }).toBeGreaterThan(0.5)
      await page.keyboard.up('KeyW')
      await page.waitForTimeout(1_000)

      expect(await flushed(page), 'the page showed itself saved').toBe(true)
      const saved = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
      await page.reload()
      await booted(page, messages)
      const restored = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
      expect(Math.hypot(restored.x - saved.x, restored.z - saved.z)).toBeLessThan(0.5)
      expect(errors).toEqual([])
      await testInfo.attach('screen', { contentType: 'image/png', body: await page.screenshot() })
      // This context is not the fixture's, so its count is annotated here; the
      // one state change is the explicit flush.
      testInfo.annotations.push({ type: 'qa-state-changes', description: '1' })
    } finally {
      await browser.close()
    }
  })
}
