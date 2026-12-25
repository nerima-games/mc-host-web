import { cpus, loadavg } from 'node:os'

import { test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'

type Spent = { ms: number; calls: number }
type Meter = { frames: number; frameMs: number; longestFrameMs: number; beats: number; gl: Record<string, Spent> }

const say = (label: string, value: unknown): void => {
  console.log(`CAUSE ${test.info().project.name} ${test.info().title} #${String(test.info().repeatEachIndex)} ${label} ${JSON.stringify(value)}`)
}

/** Times the page's animation frames, every WebGL call, and how often the main thread is free for a timer. */
const meter = (page: Page): Promise<unknown> => page.addInitScript(() => {
  const empty = (): Meter => ({ frames: 0, frameMs: 0, longestFrameMs: 0, beats: 0, gl: {} })
  let current = empty()
  Object.assign(globalThis, { takeMeter: () => { const taken = current; current = empty(); return taken } })
  const request = globalThis.requestAnimationFrame.bind(globalThis)
  globalThis.requestAnimationFrame = (callback) => request((at) => {
    const started = performance.now()
    callback(at)
    const spent = performance.now() - started
    current.frames += 1
    current.frameMs += spent
    current.longestFrameMs = Math.max(current.longestFrameMs, spent)
  })
  setInterval(() => { current.beats += 1 }, 20)
  const prototype = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const original = Object.getOwnPropertyDescriptor(prototype, name)?.value as unknown
    if (typeof original !== 'function' || name === 'constructor') continue
    prototype[name] = function (this: unknown, ...values: ReadonlyArray<unknown>): unknown {
      const started = performance.now()
      const result: unknown = Reflect.apply(original, this, values)
      const spent = (current.gl[name] ??= { ms: 0, calls: 0 })
      spent.ms += performance.now() - started
      spent.calls += 1
      return result
    }
  }
})

const watchStart = async (page: Page, metered: boolean): Promise<void> => {
  say('machine', { cpu: cpus()[0]?.model, cores: cpus().length, load: loadavg()[0] })
  if (metered) await meter(page)
  await startGameSession(page, `performance-${crypto.randomUUID()}`)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  const running = Date.now()
  let shownAfterMs: number | null = null
  let twentyAfterMs: number | null = null
  for (let second = 0; second < 40; second += 1) {
    const { seen, taken } = await page.evaluate(() => ({
      seen: { frames: Number(document.body.dataset['frames']), fps: document.querySelector('#fps-value')?.textContent,
        quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality'),
        radius: document.querySelector('#game-canvas')?.getAttribute('data-stream-radius') },
      taken: (globalThis as unknown as { takeMeter?: () => Meter }).takeMeter?.(),
    }))
    const after = Date.now() - running
    if (seen.fps !== '0') shownAfterMs ??= after
    if (seen.frames >= 20) twentyAfterMs ??= after
    const gl = Object.entries(taken?.gl ?? {})
    say(`after ${String(after)} ms`, {
      ...seen,
      ...(taken === undefined ? {} : {
        callbacks: taken.frames, frameMs: Math.round(taken.frameMs), longestFrameMs: Math.round(taken.longestFrameMs), beats: taken.beats,
        glMs: Math.round(gl.reduce((sum, [, { ms }]) => sum + ms, 0)),
        top: gl.sort(([, a], [, b]) => b.ms - a.ms).slice(0, 5).map(([name, { ms, calls }]) => `${name} ${String(Math.round(ms))}ms/${String(calls)}`),
      }),
    })
    if (shownAfterMs !== null && second >= 20) break
    await page.waitForTimeout(1_000)
  }
  say('summary', { shownAfterMs, twentyAfterMs, load: loadavg()[0] })
}

test.describe.configure({ timeout: 5 * 60_000 })

/** Answers the unmasked renderer name with a software one, the only thing this changes. */
const nameSoftwareRenderer = (page: Page): Promise<unknown> => page.addInitScript(() => {
  const UNMASKED_RENDERER_WEBGL = 0x92_46
  const original = Object.getOwnPropertyDescriptor(WebGL2RenderingContext.prototype, 'getParameter')?.value as WebGL2RenderingContext['getParameter']
  WebGL2RenderingContext.prototype.getParameter = function (this: WebGL2RenderingContext, name: number): unknown {
    return name === UNMASKED_RENDERER_WEBGL ? 'llvmpipe' : Reflect.apply(original, this, [name])
  }
})

const sayRenderer = async (page: Page): Promise<void> => {
  say('renderer', await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('webgl2')
    const info = context?.getExtension('WEBGL_debug_renderer_info')
    return info ? String(context?.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null
  }))
}

test('plain', async ({ page }) => {
  await watchStart(page, true)
  await sayRenderer(page)
})
test('named as software', async ({ page }) => {
  await nameSoftwareRenderer(page)
  await watchStart(page, true)
  await sayRenderer(page)
})
