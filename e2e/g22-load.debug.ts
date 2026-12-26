import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'

import { test, type Page } from '@playwright/test'

import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

type Work = { draws: number; vertices: number; beats: number; started: number; frames: number; quality: string | null }

const watch = (page: Page) => page.addInitScript(() => {
  const work = { draws: 0, vertices: 0, beats: 0 }
  Reflect.set(window, '__WORK__', work)
  const native = window.requestAnimationFrame.bind(window)
  const beat = () => { work.beats += 1; native(beat) }
  native(beat)
  const proto = WebGL2RenderingContext.prototype
  const { drawArrays, drawElements } = proto
  proto.drawArrays = function (mode, first, count) { work.draws += 1; work.vertices += count; drawArrays.call(this, mode, first, count) }
  proto.drawElements = function (mode, count, type, offset) { work.draws += 1; work.vertices += count; drawElements.call(this, mode, count, type, offset) }
})

const read = (page: Page): Promise<Work> => page.evaluate(() => ({
  ...(Reflect.get(window, '__WORK__') as { draws: number; vertices: number; beats: number }),
  started: performance.now(),
  frames: Number(document.body.getAttribute('data-frames')),
  quality: document.body.getAttribute('data-graphics-quality') ?? document.querySelector('#game-canvas')?.getAttribute('data-quality') ?? null,
}))

for (const load of [0, 0.5, 1]) {
  test(`G22LOAD ${String(load)} busy processes for each core`, async ({ page }, testInfo) => {
    test.setTimeout(4 * 60_000)
    const busy = Array.from({ length: Math.round(load * availableParallelism()) }, () =>
      spawn(process.execPath, ['--eval', 'for (;;) {}'], { stdio: 'ignore' }))
    try {
      await watch(page)
      const opened = Date.now()
      await startGameSession(page)
      await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
      console.log(`LOAD ${testInfo.project.name} ${String(load)} cores ${String(availableParallelism())} boot ${String(Date.now() - opened)} ms`)
      const windowOf = async (name: string, seconds: number) => {
        for (let at = 0; at < seconds; at += 5) {
          const before = await read(page)
          await page.waitForTimeout(5_000)
          const after = await read(page)
          const frames = after.frames - before.frames
          console.log(`LOAD ${testInfo.project.name} ${String(load)} ${name} +${String(at)}s ${JSON.stringify({
            ms: Math.round(after.started - before.started),
            frames,
            beats: after.beats - before.beats,
            draws: Math.round((after.draws - before.draws) / Math.max(1, frames)),
            vertices: Math.round((after.vertices - before.vertices) / Math.max(1, frames)),
            quality: after.quality,
          })}`)
        }
      }
      await windowOf('after boot', 10)
      const seeding = Date.now()
      await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
      console.log(`LOAD ${testInfo.project.name} ${String(load)} seeding ${String(Date.now() - seeding)} ms`)
      await windowOf('after seeding', 40)
    } finally {
      for (const child of busy) child.kill('SIGKILL')
    }
  })
}
