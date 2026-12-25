import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

declare global {
  interface Window {
    __audioRecording?: { stream: MediaStream; recorder?: MediaRecorder; chunks: Blob[] }
  }
}

const SCENE_CUTOFF_MS = 30 * 60_000
const DURATION_MS = SCENE_CUTOFF_MS + 5_000
const SAMPLE_MS = 1000
const SCENE_INTERVAL_MS = 6 * 60_000

test('records and observes a 30-minute audio session', async ({ page }) => {
  mkdirSync('test-results', { recursive: true })
  await page.addInitScript(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(options?: AudioContextOptions) {
        super(options)
        const destination = this.createMediaStreamDestination()
        Object.defineProperty(this, 'destination', { value: destination })
        const silence = this.createConstantSource()
        const silenceGain = this.createGain()
        silenceGain.gain.value = 0
        silence.connect(silenceGain).connect(destination)
        silence.start()
        window.__audioRecording = { stream: destination.stream, chunks: [] }
      }
    }
  })
  const scenes: number[] = []
  /** The scene at the start, then the one after each time in `scenes`. Each names its bundled track. */
  const tracks: string[] = []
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
      capture.recorder = recorder
      recorder.start(1_000)
    })
    const started = performance.now()
    let previous = await callQa<string | null>(page, 'audio.scene')
    if (previous === null) throw new Error('no scene is playing')
    tracks.push(previous)
    let nextChange = SCENE_INTERVAL_MS
    let nextNight = true
    while (performance.now() - started < DURATION_MS) {
      const elapsed = performance.now() - started
      if (nextChange < SCENE_CUTOFF_MS && elapsed < SCENE_CUTOFF_MS && elapsed >= nextChange) {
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
        tracks.push(expectedScene)
        previous = expectedScene
        nextNight = !nextNight
        nextChange += SCENE_INTERVAL_MS
      }
      const current = await callQa<string | null>(page, 'audio.scene')
      if (current === null) throw new Error('no scene is playing')
      if (current !== previous) {
        scenes.push((performance.now() - started) / 1000)
        tracks.push(current)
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
    writeFileSync('test-results/recording-scene-tracks.json', JSON.stringify(tracks))
    expect(scenes.length).toBeGreaterThan(0)
  } finally {
    const count = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands).catch(() => undefined)
    if (count !== undefined) writeFileSync('test-results/recording-qa.json', JSON.stringify(count))
  }
})
