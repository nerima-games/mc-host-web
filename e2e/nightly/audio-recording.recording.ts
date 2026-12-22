import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

declare global {
  interface Window {
    __audioRecording?: { stream: MediaStream; recorder?: MediaRecorder; chunks: Blob[] }
  }
}

const DURATION_MS = 125_000
const SAMPLE_MS = 1000
const SCENE_INTERVAL_MS = 12_000

test('records and observes a 30-minute audio session', async ({ page }) => {
  mkdirSync('test-results', { recursive: true })
  await page.addInitScript(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(options?: AudioContextOptions) {
        super(options)
        const destination = this.createMediaStreamDestination()
        Object.defineProperty(this, 'destination', { value: destination })
        const source = this.createConstantSource()
        const zero = this.createGain()
        zero.gain.value = 0
        source.connect(zero).connect(destination)
        source.start()
        window.__audioRecording = { stream: destination.stream, chunks: [] }
        const context = this
        const observations: unknown[] = []
        Object.assign(window, { __audioDiagnostics: observations })
        const sample = (event: string) => observations.push({ event, wallMs: performance.now(), audioSec: context.currentTime, state: context.state, recorderState: window.__audioRecording?.recorder?.state })
        context.addEventListener('statechange', () => sample('statechange'))
        setInterval(() => sample('sample'), 2_000)
      }
    }
  })
  const scenes: number[] = []
  try {
    await startGameSession(page, 'audio-recording')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await page.locator('canvas').click({ position: { x: 8, y: 8 } })
    await expect.poll(() => callQa<{ contextState: string | null }>(page, 'audio.report')).toMatchObject({ contextState: 'running' })
    await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
    const initialized = await page.evaluate(async () => {
      const qa = window.__NERIMA_GAMES_QA__
      if (qa === undefined) throw new Error('missing QA transport')
      return qa.dispatch('screens.debug', 'setTime', 6_000)
    })
    expect(initialized._tag).toBe('Success')
    await expect.poll(() => callQa<string | null>(page, 'audio.scene')).toBe('day')
    await page.evaluate(() => {
      const capture = window.__audioRecording
      if (capture === undefined) throw new Error('audio destination was not created')
      const recorder = new MediaRecorder(capture.stream, { mimeType: 'audio/webm;codecs=opus' })
      recorder.addEventListener('dataavailable', (event) => { if (event.data.size > 0) capture.chunks.push(event.data) })
      recorder.addEventListener('dataavailable', (event) => {
        const observations = (window as unknown as { __audioDiagnostics: unknown[] }).__audioDiagnostics
        observations.push({ event: 'chunk', wallMs: performance.now(), size: event.data.size, timecode: event.timecode })
      })
      capture.recorder = recorder
      recorder.start(1_000)
    })
    const started = performance.now()
    let previous = await callQa<string | null>(page, 'audio.scene')
    expect(previous).not.toBeNull()
    let nextChange = SCENE_INTERVAL_MS
    let nextNight = true
    while (performance.now() - started < DURATION_MS) {
      const elapsed = performance.now() - started
      if (elapsed >= nextChange) {
        const ticks = nextNight ? 18_000 : 6_000
        const response = await page.evaluate(async (value) => {
          const qa = window.__NERIMA_GAMES_QA__
          if (qa === undefined) throw new Error('missing QA transport')
          return qa.dispatch('screens.debug', 'setTime', value)
        }, ticks)
        expect(response._tag).toBe('Success')
        const expectedScene = nextNight ? 'night' : 'day'
        await expect.poll(() => callQa<string | null>(page, 'audio.scene')).toBe(expectedScene)
        expect(previous).not.toBe(expectedScene)
        scenes.push((performance.now() - started) / 1000)
        previous = expectedScene
        nextNight = !nextNight
        nextChange += SCENE_INTERVAL_MS
      }
      const current = await callQa<string | null>(page, 'audio.scene')
      expect(current).not.toBeNull()
      if (current !== previous) {
        scenes.push((performance.now() - started) / 1000)
        previous = current
      }
      await page.waitForTimeout(SAMPLE_MS)
    }
    const recording = await page.evaluate(async () => {
      const capture = window.__audioRecording
      if (capture?.recorder === undefined) throw new Error('audio recording was not started')
      const stopped = new Promise<void>((resolve) => capture.recorder?.addEventListener('stop', () => resolve(), { once: true }))
      capture.recorder.stop()
      await stopped
      const blob = new Blob(capture.chunks, { type: 'audio/webm' })
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.addEventListener('load', () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('invalid audio data')))
        reader.addEventListener('error', () => reject(reader.error))
        reader.readAsDataURL(blob)
      })
    })
    const encoded = recording.split(',')[1]
    if (encoded === undefined || encoded.length === 0) throw new Error('empty recording')
    writeFileSync('test-results/recording.webm', Buffer.from(encoded, 'base64'))
    writeFileSync('test-results/recording-scenes.json', JSON.stringify(scenes))
    const diagnostics = await page.evaluate(() => (window as unknown as { __audioDiagnostics: unknown[] }).__audioDiagnostics)
    writeFileSync('test-results/recording-diagnostics.json', JSON.stringify(diagnostics, null, 2))
    expect(scenes.length).toBeGreaterThan(0)
  } finally {
    const count = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands).catch(() => undefined)
    if (count !== undefined) writeFileSync('test-results/recording-qa.json', JSON.stringify(count))
  }
})
