import { cpus } from 'node:os'
import { test, type Browser } from '@playwright/test'

import { startGameSession } from '../helpers/session'

const VARIANTS = { land: 'http://127.0.0.1:4301', origin: 'http://127.0.0.1:4302' } as const
const CONDITIONS = ['base', 'nodraw', 'half', 'noaa', 'noblend'] as const
const REPEATS = 4

const instrument = (condition: string): void => {
  const stats = { draws: 0, indices: 0, callbackMs: 0, programs: {} as Record<string, [number, number]> }
  Object.assign(window, { probeStats: stats })
  const names = new WeakMap<WebGLShader, string>()
  const programNames = new WeakMap<WebGLProgram, string>()
  let current = 'none'
  const gl = WebGL2RenderingContext.prototype
  const shaderSource = gl.shaderSource
  gl.shaderSource = function (shader, source) {
    const type = /#define SHADER_TYPE (\S+)/.exec(source)?.[1] ?? 'raw'
    const name = /#define SHADER_NAME (\S+)/.exec(source)?.[1] ?? ''
    const flags = ['USE_INSTANCING', 'USE_ALPHATEST', 'USE_SKINNING', 'USE_FOG', 'USE_MAP'].filter((flag) => source.includes(`#define ${flag}`))
    names.set(shader, [type, name, ...flags].join('/'))
    shaderSource.call(this, shader, source)
  }
  const attachShader = gl.attachShader
  gl.attachShader = function (program, shader) {
    if (!programNames.has(program)) programNames.set(program, names.get(shader) ?? 'raw')
    attachShader.call(this, program, shader)
  }
  const useProgram = gl.useProgram
  gl.useProgram = function (program) {
    current = program === null ? 'none' : programNames.get(program) ?? 'raw'
    useProgram.call(this, program)
  }
  for (const method of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'] as const) {
    const original = gl[method] as (...args: Array<number>) => void
    ;(gl as unknown as Record<string, unknown>)[method] = function (this: WebGL2RenderingContext, ...args: Array<number>) {
      const blend = this.isEnabled(this.BLEND)
      const vertices = method.startsWith('drawElements') ? args[1]! : args[2]!
      const instances = method === 'drawElementsInstanced' ? args[4]! : method === 'drawArraysInstanced' ? args[3]! : 1
      const entry = (stats.programs[`${current}${blend ? '/blend' : ''}`] ??= [0, 0])
      entry[0] += 1
      entry[1] += vertices * instances
      stats.draws += 1
      stats.indices += vertices * instances
      if (condition === 'nodraw' || (condition === 'noblend' && blend)) return
      original.apply(this, args)
    }
  }
  if (condition === 'noaa') {
    const getContext = HTMLCanvasElement.prototype.getContext as (...args: Array<unknown>) => unknown
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: object) {
      return getContext.call(this, kind, { ...options, antialias: false })
    } as typeof HTMLCanvasElement.prototype.getContext
  }
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) => raf((time) => {
    const start = performance.now()
    callback(time)
    stats.callbackMs += performance.now() - start
  })
}

const measure = async (browser: Browser, variant: keyof typeof VARIANTS, condition: string, shot: string | undefined) => {
  const viewport = condition === 'half' ? { width: 640, height: 360 } : { width: 1280, height: 720 }
  const context = await browser.newContext({ baseURL: VARIANTS[variant], viewport })
  const page = await context.newPage()
  await page.addInitScript(instrument, condition)
  await startGameSession(page, `probe-${crypto.randomUUID()}`)
  await page.waitForFunction(() => Number(document.querySelector('#fps-value')?.textContent) > 0, undefined, { timeout: 60_000 })
  await page.waitForTimeout(2_000)
  const read = () => page.evaluate(() => ({
    frames: Number(document.body.dataset['frames']),
    at: performance.now(),
    stats: structuredClone((window as unknown as { probeStats: { draws: number; indices: number; callbackMs: number; programs: Record<string, [number, number]> } }).probeStats),
    canvas: { ...document.querySelector<HTMLCanvasElement>('#game-canvas')!.dataset },
    size: [document.querySelector<HTMLCanvasElement>('#game-canvas')!.width, document.querySelector<HTMLCanvasElement>('#game-canvas')!.height],
  }))
  const first = await read()
  await page.waitForTimeout(8_000)
  const last = await read()
  const frames = last.frames - first.frames
  const seconds = (last.at - first.at) / 1_000
  const per = (value: number) => Math.round(value / frames)
  const programs = Object.fromEntries(Object.entries(last.stats.programs).map(([name, [draws, indices]]) => {
    const [d0, i0] = first.stats.programs[name] ?? [0, 0]
    return [name, [per(draws - d0), per(indices - i0)]]
  }))
  console.log('PROBE', JSON.stringify({
    variant, condition, fps: Number((frames / seconds).toFixed(2)),
    draws: per(last.stats.draws - first.stats.draws), indices: per(last.stats.indices - first.stats.indices),
    callbackMsPerFrame: per(last.stats.callbackMs - first.stats.callbackMs),
    size: last.size,
    ...(shot === undefined ? {} : { programs, canvas: last.canvas }),
  }))
  if (shot !== undefined) await page.screenshot({ path: shot })
  await context.close()
}

test('measure the desktop performance scene', async ({ browser }) => {
  console.log('PROBE cpu', cpus()[0]?.model, cpus().length)
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    for (const condition of CONDITIONS) {
      for (const variant of repeat % 2 === 0 ? ['land', 'origin'] as const : ['origin', 'land'] as const) {
        await measure(browser, variant, condition, repeat === 0 && condition === 'base' ? `test-results/probe-${variant}.png` : undefined)
      }
    }
  }
})
