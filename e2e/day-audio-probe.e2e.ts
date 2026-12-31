import { readdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

test('loads, decodes, and starts the day music', async ({ page }) => {
  const file = readdirSync('dist/web/assets').find((name) => /^day-.*\.ogg$/u.test(name))
  expect(file).toBeDefined()
  await page.goto('/404.html')
  await page.setContent('<button>Play</button>')
  const pending = page.evaluate((asset) => new Promise<{ status: number; duration: number; sounding: boolean }>((resolve, reject) => {
    document.querySelector('button')!.addEventListener('click', () => {
      void (async () => {
        const context = new AudioContext()
        await context.resume()
        const response = await fetch(`/assets/${asset}`)
        if (!response.ok) throw new Error(`fetch: ${response.status}`)
        const buffer = await context.decodeAudioData(await response.arrayBuffer())
        const source = context.createBufferSource()
        const analyser = context.createAnalyser()
        source.buffer = buffer
        source.connect(analyser)
        analyser.connect(context.destination)
        source.start()
        const samples = new Float32Array(analyser.fftSize)
        let sounding = false
        for (let attempt = 0; attempt < 60 && !sounding; attempt += 1) {
          await new Promise((done) => setTimeout(done, 50))
          analyser.getFloatTimeDomainData(samples)
          sounding = samples.some((sample) => sample !== 0)
        }
        resolve({ status: response.status, duration: buffer.duration, sounding })
      })().catch(reject)
    }, { once: true })
  }), file)
  await page.getByRole('button', { name: 'Play' }).click()
  const result = await pending
  expect(result.status).toBe(200)
  expect(result.duration).toBeGreaterThan(0)
  expect(result.sounding).toBe(true)
})
