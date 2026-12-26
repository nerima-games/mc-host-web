import { writeFile } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'

import type { HitFeedbackSnapshot } from '../apps/web/tick/hit-feedback'
import { test } from './catalog/cases/measured'
import { chooseGraphics } from './helpers/graphics'
import { callQa, callQaWithFrames } from './helpers/qa'
import { freezeScreen, lockOnCanvas, startWorld } from './helpers/screens'
import { waitForSimulationProgress } from './helpers/simulation-wait'

// The fixture hands out eight arrows. A tracer lives 0.12 s, so a slow frame can miss one.
const ARROWS = 8

type Pose = { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }; readonly yawRadians: number; readonly pitchRadians: number }

const poseOf = async (page: Page): Promise<Pose> => (await callQa<{ readonly pose: Pose }>(page, 'gameplay.snapshot')).pose

/** Stops the screen on a frame that draws a tracer; false when the arrow's tracer came and went. */
const freezeOnTracer = (page: Page, drawnBefore: number): Promise<boolean> => page.evaluate(async (drawn) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    readonly dispatch: (namespace: string, operation: string, input: null) => Promise<{ readonly value?: unknown }>
  }
  const read = async () => (await qa.dispatch('hitFeedback', 'snapshot', null)).value as HitFeedbackSnapshot
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline) {
    const { tracersActive, tracersDrawn } = await read()
    if (tracersActive > 0) {
      await qa.dispatch('screens.debug', 'freeze', null)
      if ((await read()).tracersActive > 0) return true
      await qa.dispatch('screens.debug', 'unfreeze', null)
    }
    if (tracersActive === 0 && tracersDrawn > drawn) return false
    await new Promise((resolve) => { requestAnimationFrame(resolve) })
  }
  return false
}, drawnBefore)

const captureWorld = (page: Page): Promise<Buffer> => page.screenshot({
  scale: 'css',
  style: 'body *:not(#game-canvas):not(:has(#game-canvas)) { visibility: hidden !important; }',
})

const compare = (page: Page, withTracer: Buffer, without: Buffer) => page.evaluate(async ([first, second]) => {
  const decode = async (base64: string): Promise<ImageData> => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!
    context.drawImage(picture, 0, 0)
    return context.getImageData(0, 0, picture.width, picture.height)
  }
  const [live, gone] = [await decode(first!), await decode(second!)]
  const isLine = ({ data }: ImageData, offset: number): boolean => {
    const [red, green, blue] = [data[offset]!, data[offset + 1]!, data[offset + 2]!]
    return red >= 225 && green >= 205 && blue >= 150 && blue <= 235 && red - blue >= 20
  }
  let line = 0
  let changed = 0
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  const brightest: number[][] = []
  for (let offset = 0; offset < live.data.length; offset += 4) {
    const delta = [0, 1, 2].map((channel) => live.data[offset + channel]! - gone.data[offset + channel]!)
    if (Math.max(...delta.map(Math.abs)) < 24) continue
    changed += 1
    if (isLine(live, offset) && !isLine(gone, offset)) line += 1
    const [x, y] = [(offset / 4) % live.width, Math.floor(offset / 4 / live.width)]
    box[0] = Math.min(box[0]!, x); box[1] = Math.min(box[1]!, y); box[2] = Math.max(box[2]!, x); box[3] = Math.max(box[3]!, y)
    if (delta.every((step) => step > 0)) brightest.push([delta[0]! + delta[1]! + delta[2]!, x, y, ...live.data.slice(offset, offset + 3), ...gone.data.slice(offset, offset + 3)])
  }
  return { size: [live.width, live.height], line, changed, box, brightest: brightest.sort((one, other) => other[0]! - one[0]!).slice(0, 12) }
}, [withTracer.toString('base64'), without.toString('base64')])

type DrawLog = { frame: number; last: number; lines: Array<{ at: number; frame: number; target: string; first: number; pixels: number; error: number }>; frames: number[] }

const watchDraws = (page: Page) => page.addInitScript(() => {
  const log: DrawLog = { frame: 0, last: 0, lines: [], frames: [] }
  Reflect.set(window, '__DRAWS__', log)
  const native = window.requestAnimationFrame.bind(window)
  const beat = () => { log.frame += 1; native(beat) }
  native(beat)
  const isLine = (data: Uint8Array, at: number) => data[at]! >= 225 && data[at + 1]! >= 205 && data[at + 2]! >= 150 && data[at + 2]! <= 235 && data[at]! - data[at + 2]! >= 20
  const count = (gl: WebGL2RenderingContext) => {
    const [width, height] = [gl.drawingBufferWidth, gl.drawingBufferHeight]
    const data = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data)
    let pixels = 0
    for (let at = 0; at < data.length; at += 4) if (isLine(data, at)) pixels += 1
    return pixels
  }
  const proto = WebGL2RenderingContext.prototype
  const drawArrays = proto.drawArrays
  const drawElements = proto.drawElements
  const mark = () => { log.last = performance.now(); if (log.frames.at(-1) !== log.frame) { log.frames.push(log.frame); if (log.frames.length > 12) log.frames.shift() } }
  proto.drawElements = function (...args) { mark(); drawElements.apply(this, args) }
  proto.drawArrays = function (mode, first, amount) {
    mark()
    drawArrays.call(this, mode, first, amount)
    if (mode !== this.LINES || amount !== 2) return
    const gl = this
    const target = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    const entry = { at: performance.now(), frame: log.frame, target: target === null ? 'canvas' : 'texture', first: target === null ? count(gl) : -1, pixels: -1, error: 0 }
    log.lines.push(entry)
    queueMicrotask(() => {
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
      entry.pixels = count(gl)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound)
      entry.error = gl.getError()
    })
  }
})

const drawsOf = (page: Page) => page.evaluate(() => ({ now: performance.now(), ...(Reflect.get(window, '__DRAWS__') as DrawLog) }))

for (const quality of ['high', 'low'] as const) {
test(`G22ARROW ${quality}`, async ({ page }, testInfo) => {
  test.setTimeout(4 * 60_000)
  await watchDraws(page)
  await chooseGraphics(page, { quality, adaptive: false })
  await startWorld(page)
  await callQa(page, 'gameplay.seedBowProjectileEncounter')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<{ readonly fall: { readonly grounded: boolean } }>(page, 'gameplay.snapshot'),
    ({ fall }) => fall.grounded,
    { description: 'the player stands on the floor' },
  )
  await lockOnCanvas(page)
  const stance = await poseOf(page)

  let frozen = false
  for (let shot = 0; shot < ARROWS && !frozen; shot += 1) {
    const { tracersDrawn } = await callQa<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot')
    const watched = freezeOnTracer(page, tracersDrawn)
    await page.mouse.down({ button: 'right' })
    await page.waitForTimeout(350)
    await page.mouse.up({ button: 'right' })
    frozen = await watched
  }
  expect(frozen, 'no arrow left a tracer on a drawn frame').toBe(true)
  expect(await poseOf(page)).toEqual(stance)
  const counts = () => callQa<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot')
  const draws = [await drawsOf(page)]
  const states = [await counts()]
  const shots: Array<readonly [string, Buffer]> = [['at once', await captureWorld(page)]]
  await page.waitForTimeout(1_000)
  shots.push(['after a second', await captureWorld(page)])
  await page.locator('#game-canvas').evaluate((canvas: HTMLCanvasElement) => { canvas.style.opacity = '0.999' })
  await page.waitForTimeout(500)
  shots.push(['after a style change', await captureWorld(page)])
  await page.locator('#game-canvas').evaluate((canvas: HTMLCanvasElement) => { canvas.style.opacity = '' })
  states.push(await counts())
  draws.push(await drawsOf(page))

  await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { readonly dispatch: (namespace: string, operation: string, input: null) => Promise<unknown> }
    await qa.dispatch('screens.debug', 'unfreeze', null)
  })
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot'),
    ({ tracersActive, particlesActive }) => tracersActive === 0 && particlesActive === 0,
    { description: 'the tracer expires' },
  )
  await freezeScreen(page)

  const without = await captureWorld(page)
  console.log(`CAUSE ${testInfo.project.name} arrow ${quality} states ${JSON.stringify(states)}`)
  for (const draw of draws) console.log(`CAUSE ${testInfo.project.name} arrow ${quality} draws ${JSON.stringify(draw)}`)
  await writeFile(testInfo.outputPath('without.png'), without)
  for (const [name, picture] of shots) {
    await writeFile(testInfo.outputPath(`${name.replaceAll(' ', '-')}.png`), picture)
    await testInfo.attach(name, { body: picture, contentType: 'image/png' })
    const { line, changed, box } = await compare(page, picture, without)
    console.log(`CAUSE ${testInfo.project.name} arrow ${quality} ${name} ${JSON.stringify({ line, changed, box })}`)
  }
})
}
