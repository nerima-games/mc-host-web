import { test } from '@playwright/test'
import { startGameSession } from './helpers/session'

const say = (label: string, value: unknown): void => {
  console.log(`CAUSE ${test.info().project.name} ${process.env['DISPLAY'] === undefined ? 'headless' : 'window'} ${label} ${JSON.stringify(value)}`)
}

test('desktop 1280x720 frames and the FPS readout over a minute', async ({ page }, testInfo) => {
  test.setTimeout(4 * 60_000)
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) say(`console ${message.type()}`, message.text().slice(0, 300)) })
  page.on('pageerror', (error) => { say('page error', String(error).slice(0, 300)) })
  await startGameSession(page, `performance-${crypto.randomUUID()}`)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  const running = Date.now()
  const read = () => page.evaluate(() => {
    const readout = document.querySelector('#fps-value[data-fps-source="mx-ui-frame-dt"]')
    return {
      frames: Number(document.body.dataset['frames']),
      fps: readout?.textContent ?? null,
      visible: document.visibilityState,
      focus: document.hasFocus(),
      memory: 'memory' in performance,
      at: performance.now(),
    }
  })
  let firstShown: number | undefined
  const samples: Array<{ frames: number; fps: string | null; at: number }> = []
  for (let second = 0; second <= 60; second += 1) {
    const sample = await read()
    samples.push(sample)
    if (firstShown === undefined && sample.fps !== '0' && sample.fps !== null) firstShown = Date.now() - running
    if (second <= 30 || second % 10 === 0) say(`after ${String(Date.now() - running)} ms`, sample)
    if (second === 14 || second === 45) await page.screenshot({ path: testInfo.outputPath(`at-${String(second)}.png`) })
    await page.waitForTimeout(1_000)
  }
  const steady = samples.slice(-20)
  const [first, last] = [steady[0]!, steady.at(-1)!]
  say('summary', {
    firstFpsAfterMs: firstShown ?? null,
    steadyFps: (last.frames - first.frames) / ((last.at - first.at) / 1_000),
    steadyReadout: steady.map(({ fps }) => fps).join(' '),
  })
})
