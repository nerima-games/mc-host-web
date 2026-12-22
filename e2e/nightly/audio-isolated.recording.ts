import { mkdirSync, writeFileSync } from 'node:fs'
import { test } from '@playwright/test'

test('diagnostic isolated audio capture', async ({ page }) => {
  mkdirSync('test-results', { recursive: true })
  await page.goto('/')
  await page.locator('body').click({ position: { x: 8, y: 8 } })
  const result = await page.evaluate(async () => {
    const context = new AudioContext()
    await context.resume()
    const silent = context.createMediaStreamDestination()
    const tone = context.createMediaStreamDestination()
    const oscillator = context.createOscillator()
    oscillator.connect(tone)
    oscillator.start()
    const record = (stream: MediaStream) => {
      const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
      const chunks: Blob[] = []
      recorder.addEventListener('dataavailable', (event) => { if (event.data.size > 0) chunks.push(event.data) })
      recorder.start(1000)
      return { recorder, chunks }
    }
    const a = record(silent.stream)
    const b = record(tone.stream)
    const start = { wall: performance.now(), audio: context.currentTime, state: context.state }
    await new Promise<void>((resolve) => setTimeout(resolve, 95_000))
    const end = { wall: performance.now(), audio: context.currentTime, state: context.state }
    const finish = async ({ recorder, chunks }: ReturnType<typeof record>) => {
      const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }))
      recorder.stop()
      await stopped
      const blob = new Blob(chunks, { type: 'audio/webm' })
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.addEventListener('load', () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('invalid recording')))
        reader.addEventListener('error', () => reject(reader.error))
        reader.readAsDataURL(blob)
      })
    }
    const recordings = await Promise.all([finish(a), finish(b)])
    oscillator.stop()
    await context.close()
    return { start, end, recordings }
  })
  for (const [index, name] of ['silent', 'tone'].entries()) {
    const encoded = result.recordings[index]?.split(',')[1]
    if (encoded === undefined) throw new Error('missing recording')
    writeFileSync(`test-results/${name}.webm`, Buffer.from(encoded, 'base64'))
  }
  writeFileSync('test-results/clock.json', JSON.stringify({ start: result.start, end: result.end }))
})
