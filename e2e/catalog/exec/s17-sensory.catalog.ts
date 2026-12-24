import { expect, type Page, type TestInfo } from '@playwright/test'
import { PNG } from 'pngjs'

import { readFixture } from '../../helpers/open-fixture'
import { annotateQaStateChanges, test, watchQaStateChanges } from '../cases/measured'
import { lockPointer, lookAt } from '../../drivers/input'
import { GoalStageId, NIGHT_END_FRACTION, NIGHT_START_FRACTION } from '@nerima-games/mx-gameplay'
import { runAutopilot } from '../../drivers/autopilot'
import { driveNovice, type NoviceProgress } from '../../drivers/novice/drive'
import { novicePhrases } from '../../drivers/novice-phrases'
import { ticksBetween } from '../../helpers/ticks'
import { autoStartSessions, startGameSession } from '../../helpers/session'
import { compareImages, MAX_DIFFERENCE } from '../../screens/compare'
import { savedWorld, type Scene, type SceneBlock } from '../../../test/fixtures/catalog-save'
import { E2E_BASE_URL } from '../../../playwright.config'
import { openScene } from './save-fixture'
import { advance, installRecorder, takeRecording, type Reading, type Recording } from './s17-recorder'
import { readTargets, readTexts } from './s17-text'

/**
 * Catalog stream S17: sensory proxies. A row fails when a measurement breaks a limit
 * the documents give, and passes only when every proxy of the row has such a limit
 * and keeps it. A row with a proxy no document limits ends as skipped (not-run) and
 * names that proxy; its measurement is attached.
 */

const EYE_HEIGHT = 1.62
const TICK_SECS = 0.05

const record = async (testInfo: TestInfo, name: string, measures: unknown): Promise<void> => {
  await testInfo.attach(name, { contentType: 'application/json', body: JSON.stringify(measures) })
}

const notJudged = (what: string): void => { test.skip(true, `every documented limit holds; not judged: ${what}`) }

const padOf = () => {
  const { state } = savedWorld(readFixture('F03').records, 'fixture-f03')
  const { x, y, z } = state.player.feetPosition
  return { state, x, y, z }
}

/** F03's levelled pad with the player facing -z, its long side, and holding nothing. */
const onPad = async (page: Page, scene: Scene = {}, pitchRadians = 0): Promise<void> => {
  const { state } = padOf()
  const player = { ...state.player, yawRadians: 0, pitchRadians }
  await installRecorder(page)
  await openScene(page, 'F03', { slots: [], ...scene, state: { player, ...scene.state } })
  await lockPointer(page)
  await advance(page, 1)
  await takeRecording(page)
}

const flat = (from: Reading, to: Reading): number => Math.hypot(to.feet.x - from.feet.x, to.feet.z - from.feet.z)
const inputOf = ({ inputs }: Recording, type: string): Reading => {
  const input = inputs.find((reading) => reading.type === type)
  if (input === undefined) throw new Error(`the game page received no ${type}`)
  return input
}

/** Waits for a sample taken after the last `takeRecording`. */
const waitForSample = async (page: Page): Promise<Reading[]> => {
  await advance(page, TICK_SECS)
  return (await takeRecording(page)).samples
}

test('sensory 01: response to input', { tag: '@catalog:sensory/01' }, async ({ page }, testInfo) => {
  await onPad(page)
  const late: string[] = []
  const moves: { ticks: number; ms: number }[] = []
  for (let trial = 0; trial < 10; trial += 1) {
    const key = trial % 2 === 0 ? 'KeyW' : 'KeyS'
    await takeRecording(page)
    await page.keyboard.down(key)
    await advance(page, 0.3)
    await page.keyboard.up(key)
    const recording = await takeRecording(page)
    const input = inputOf(recording, 'keydown')
    // 80-performance section 4.2: movement starts within one tick of the key.
    const still = recording.samples.find((sample) => ticksBetween(input.secs, sample.secs) >= 1 && flat(input, sample) === 0)
    if (still !== undefined) late.push(`${key} ${String(trial)}: ${String(ticksBetween(input.secs, still.secs))} ticks after the key the player had not moved`)
    const moved = recording.samples.find((sample) => sample.ms > input.ms && flat(input, sample) > 0)
    if (moved !== undefined) moves.push({ ticks: ticksBetween(input.secs, moved.secs), ms: moved.ms - input.ms })
    await advance(page, 1)
  }

  const turn = async (steps: number, dx: number, dy: number): Promise<number> => {
    await page.mouse.move(400, 300)
    await advance(page, 0.2)
    await takeRecording(page)
    const before = (await waitForSample(page)).at(-1)!
    await page.mouse.move(400 + dx, 300 + dy, { steps })
    await advance(page, 0.3)
    const recording = await takeRecording(page)
    const input = inputOf(recording, 'mousemove')
    // The same section: the view turns in the frame that follows the mouse, with none held back.
    const held = recording.samples.find((sample) => sample.frame > input.frame && sample.yaw === before.yaw && sample.pitch === before.pitch)
    if (held !== undefined) late.push(`mouse ${String(dx)},${String(dy)}: the view had not turned ${String(held.frame - input.frame)} frames after the mouse`)
    const after = recording.samples.at(-1)!
    return Math.hypot(after.yaw - before.yaw, after.pitch - before.pitch)
  }
  const turns = { once: await turn(1, 100, 0), inTen: await turn(10, 100, 0), back: await turn(1, -100, 0), down: await turn(1, 0, 100) }
  await record(testInfo, 'response', { moves, turns, late })
  expect.soft(moves.length, 'presses that moved the player').toBe(10)
  expect.soft(late).toEqual([])
  // No input held back or dropped means that 100 px turn the view by one angle, however they arrive.
  for (const [name, angle] of Object.entries(turns)) {
    expect.soft(angle, name).toBeGreaterThan(0)
    expect.soft(Math.abs(angle / turns.once - 1), `${name}: ${String(angle)} rad for 100 px`).toBeLessThan(0.001)
  }
})

test('sensory 02: walk speed curve and jump arc', { tag: '@catalog:sensory/02' }, async ({ page }, testInfo) => {
  // verification-catalog D-01 gives the speeds; cat-t1-design fixes 0.01 b/s as the tolerance.
  const gaits = [['walk', ['KeyW'], 4.317], ['sprint', ['ControlLeft', 'KeyW'], 5.612], ['sneak', ['ShiftLeft', 'KeyW'], 1.295]] as const
  const curves: Record<string, unknown> = {}
  for (const [name, keys, expected] of gaits) {
    await onPad(page)
    for (const key of keys) await page.keyboard.down(key)
    await advance(page, 1)
    for (const key of [...keys].reverse()) await page.keyboard.up(key)
    await advance(page, 0.5)
    const { samples, inputs } = await takeRecording(page)
    const start = inputs.filter(({ type }) => type === 'keydown').at(-1)!.secs
    const steady = samples.filter(({ secs }) => secs >= start + 0.5 && secs <= start + 1)
    const [from, to] = [steady[0]!, steady.at(-1)!]
    const speed = flat(from, to) / (to.secs - from.secs)
    curves[name] = { speed, expected, feet: samples.map(({ secs, feet }) => ({ secs: secs - start, ...feet })) }
    expect.soft(Math.abs(speed - expected), `${name}: ${speed.toFixed(3)} b/s, expected ${String(expected)}`).toBeLessThanOrEqual(0.01)
  }

  await onPad(page)
  const arcs: { secs: number; height: number }[][] = []
  for (let jump = 0; jump < 5; jump += 1) {
    await page.keyboard.press('Space', { delay: 100 })
    await advance(page, 1.5)
    const { samples, inputs } = await takeRecording(page)
    const input = inputs.find(({ type }) => type === 'keydown')!
    arcs.push(samples.map(({ secs, feet }) => ({ secs: secs - input.secs, height: feet.y - input.feet.y })))
  }
  // A frame can step over the top but never above it, so the highest of the jumps is the closest reading.
  const apex = Math.max(...arcs.flat().map(({ height }) => height))
  await record(testInfo, 'movement', { curves, apex, arcs })
  // D-02 says about 1.25 blocks.
  expect.soft(Math.abs(apex - 1.25), `jump of ${apex.toFixed(3)} blocks, expected 1.25`).toBeLessThanOrEqual(0.05)
  expect(testInfo.errors).toEqual([])
  notJudged('the acceleration curve and the shape of the jump arc (no document gives reference values)')
})

/** Mean brightness difference per pixel, 0 to 255. */
const meanDifference = (left: PNG, right: PNG): number => {
  let total = 0
  for (let index = 0; index < left.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) total += Math.abs(left.data[index + channel]! - right.data[index + channel]!)
  }
  return total / (left.data.length / 4) / 3
}

test('sensory 03: mining time and crack stages', { tag: '@catalog:sensory/03' }, async ({ page }, testInfo) => {
  const { x, y, z } = padOf()
  const at = { x: Math.floor(x), y, z: Math.floor(z) - 2 }
  const pitch = -Math.atan2(EYE_HEIGHT - 0.5, z - (at.z + 0.5))
  const viewport = page.viewportSize()!
  const clip = { x: viewport.width / 2 - 60, y: viewport.height / 2 - 60, width: 120, height: 120 }
  const shoot = async (): Promise<PNG> => PNG.sync.read(await page.screenshot({ clip, style: '#hud-root, #game-shell > :not(canvas) { visibility: hidden !important }' }))
  const measured: unknown[] = []
  // 40-gameplay-journeys J1 gives the log 3.0 s. An unsuitable tool takes five times as long,
  // of the 1.25 s in completion-criteria or of stone's hardness of 1.5 (S2): the documents do
  // not say which, so only a time outside both readings fails.
  for (const [block, least, most] of [['oak_log', 60, 60], ['stone', 125, 150]] as const) {
    const blocks: SceneBlock[] = [{ dimension: 'overworld', at, block }]
    await onPad(page, { blocks }, pitch)
    const still = [await shoot(), await shoot(), await shoot()]
    const noise = Math.max(meanDifference(still[0]!, still[1]!), meanDifference(still[1]!, still[2]!))
    await takeRecording(page)
    await page.mouse.down()
    await advance(page, most * TICK_SECS + 1)
    await page.mouse.up()
    const recording = await takeRecording(page)
    const input = inputOf(recording, 'mousedown')
    const broken = recording.samples.findIndex((sample) => sample.breaks > input.breaks)
    const progress = [...new Set(recording.samples.map((sample) => sample.progress).filter((value) => value !== null))]
    const ticks = broken < 0 ? null : {
      after: ticksBetween(input.secs, recording.samples[Math.max(0, broken - 1)]!.secs),
      by: ticksBetween(input.secs, recording.samples[broken]!.secs),
    }
    measured.push({ block, least, most, ticks, progress, noise })
    // A frame can run several ticks, so the break is known to lie in (after, by]; the press itself may take one tick.
    expect.soft(ticks, `${block} breaks`).not.toBeNull()
    if (ticks !== null) {
      expect.soft(ticks.by, `${block}: broken within ${String(ticks.by)} ticks, expected ${String(least)} or more`).toBeGreaterThanOrEqual(least)
      expect.soft(ticks.after, `${block}: unbroken after ${String(ticks.after)} ticks, expected ${String(most)} or less`).toBeLessThanOrEqual(most + 1)
    }
  }

  // 20-screens-play S06: the crack has 10 stages. It is drawn on the block, so it is read from pictures of the block.
  await onPad(page, { blocks: [{ dimension: 'overworld', at, block: 'stone' }] }, pitch)
  const pictures: PNG[] = [await shoot(), await shoot()]
  await page.mouse.down()
  const deadline = Date.now() + 120_000
  const breaks = (): Promise<number> => page.locator('#game-canvas').getAttribute('data-breaks-completed').then((value) => Number(value ?? 0))
  const before = await breaks()
  while (await breaks() === before && Date.now() < deadline) pictures.push(await shoot())
  await page.mouse.up()
  const steps = pictures.slice(1).map((picture, index) => meanDifference(pictures[index]!, picture))
  await testInfo.attach('uncracked', { contentType: 'image/png', body: PNG.sync.write(pictures[0]!) })
  await testInfo.attach('cracked', { contentType: 'image/png', body: PNG.sync.write(pictures.at(-2)!) })
  const noise = steps[0]!
  const cracked = Math.max(...pictures.slice(2, -1).map((picture) => meanDifference(pictures[0]!, picture)))
  await record(testInfo, 'mining', { measured, crackSteps: steps, noise, cracked })
  expect.soft(cracked, 'the block looks different while it is mined').toBeGreaterThan(noise)
  expect(testInfo.errors).toEqual([])
  notJudged('the exact time of bare-handed stone (the documents allow 6.25 s and 7.5 s) and the 10 crack stages (the pictures and their differences are attached)')
})

const ZOMBIE = 'zombie'

/** A lone zombie two blocks in front of the unarmed player at midnight, when daylight cannot burn it. */
const facingZombie = async (page: Page): Promise<void> => {
  const { state, x, y, z } = padOf()
  const exhibit = savedWorld(readFixture('F12').records, 'fixture-f12').state
  const zombie = exhibit.entities.overworld.entities.find(({ kind }) => kind === ZOMBIE)
  if (zombie === undefined) throw new Error('F12 has no zombie')
  await onPad(page, {
    state: {
      time: exhibit.time,
      entities: { ...state.entities, overworld: { entities: [{ ...zombie, feetPosition: { ...zombie.feetPosition, x, y, z: z - 2 } }], nextSerial: 1 } },
    },
  })
}

const zombieIn = (sample: Reading) => sample.mobs.find(({ id }) => id === 'e:0')

/** The first sample in which the zombie has less health than in the one before; the click that locks the pointer may already have hurt it. */
const hitIndex = (samples: readonly Reading[]): number => samples.findIndex((sample, index) =>
  index > 0 && (zombieIn(sample)?.health ?? Number.POSITIVE_INFINITY) < (zombieIn(samples[index - 1]!)?.health ?? 0))

/** Punches the zombie until its health drops, and returns everything recorded meanwhile. */
const punchZombie = async (page: Page): Promise<Recording> => {
  const whole: Recording = { samples: [], inputs: [] }
  const collect = async (): Promise<Reading[]> => {
    const { samples, inputs } = await takeRecording(page)
    whole.samples.push(...samples)
    whole.inputs.push(...inputs)
    return samples
  }
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await advance(page, 0.1)
    const now = (await collect()).at(-1)
    const zombie = now === undefined ? undefined : zombieIn(now)
    if (now === undefined || zombie === undefined) break
    const [dx, dy, dz] = [zombie.feet.x - now.feet.x, zombie.feet.y + 1 - now.feet.y - EYE_HEIGHT, zombie.feet.z - now.feet.z]
    await lookAt(page, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)))
    // Not `click(x, y)`: moving there would turn the view away again.
    await page.mouse.down()
    await page.mouse.up()
    await advance(page, 0.6)
    await collect()
    if (hitIndex(whole.samples) > 0) break
  }
  return whole
}

type HitResponse = { readonly markerMs: number | null; readonly soundMs: number | null; readonly knockback: number }

const hitResponse = ({ samples }: Recording): HitResponse | null => {
  const at = hitIndex(samples)
  if (at < 1) return null
  const [before, hit] = [samples[at - 1]!, samples[at]!]
  const heard = new Set(before.cues)
  const since = samples.slice(at).filter(({ ms }) => ms <= hit.ms + 1_000)
  const marker = since.find((sample) => sample.hitMarker)
  const sound = since.find((sample) => sample.cues.some((cue) => /^(entityHit|mobHurt)@/.test(cue) && !heard.has(cue)))
  const from = zombieIn(before)!.feet
  return {
    markerMs: marker === undefined ? null : marker.ms - hit.ms,
    soundMs: sound === undefined ? null : sound.ms - hit.ms,
    knockback: Math.max(...since.map((sample) => {
      const to = zombieIn(sample)?.feet ?? from
      return Math.hypot(to.x - from.x, to.z - from.z)
    })),
  }
}

test('sensory 04: hit response, knockback and damage flash', { tag: '@catalog:sensory/04' }, async ({ page }, testInfo) => {
  await facingZombie(page)
  const taken: Reading[] = []
  for (let waited = 0; waited < 20 && !taken.some(({ health }) => health < 20); waited += 1) {
    await advance(page, 1)
    taken.push(...(await takeRecording(page)).samples)
  }
  await advance(page, 1)
  taken.push(...(await takeRecording(page)).samples)
  const hurt = taken.find(({ health }) => health < 20)
  const shown = taken.findIndex(({ secs, damageEdge }) => hurt !== undefined && secs >= hurt.secs && damageEdge !== null)
  const hidden = taken.findIndex(({ damageEdge }, index) => index > shown && damageEdge === null)
  const flash = shown < 0 ? [] : taken.slice(shown, hidden < 0 ? undefined : hidden)
  const flashSecs = flash.length === 0 ? 0 : flash.at(-1)!.secs - flash[0]!.secs

  const response = hitResponse(await punchZombie(page))
  await record(testInfo, 'combat', { hurt: hurt?.health ?? null, flashSecs, flashDirection: flash[0]?.damageEdge ?? null, response })
  expect.soft(hurt, 'the zombie hurt the player').toBeDefined()
  // 20-screens-play S33: the edge the damage came from turns red for 0.6 s. A tick either way is the sampling error.
  expect.soft(Math.abs(flashSecs - 0.6), `the red edge showed for ${flashSecs.toFixed(2)} s, expected 0.6`).toBeLessThanOrEqual(2 * TICK_SECS)
  // UX#11: crosshair and sound answer a hit within 100 ms.
  expect.soft(response, 'the player hurt the zombie').not.toBeNull()
  for (const [name, ms] of [['crosshair', response?.markerMs], ['sound', response?.soundMs]] as const) {
    expect.soft(ms ?? Number.POSITIVE_INFINITY, `${name} answers the hit`).toBeLessThanOrEqual(100)
  }
  expect(testInfo.errors).toEqual([])
  notJudged('hit stop and knockback distance (no document gives reference values)')
})

const HUD = ['hotbar', 'heart-row', 'shank-row', 'experience', 'time-cue', 'goal-tracker', 'crosshair']

test('sensory 05: a still view does not flicker and the HUD does not overlap', { tag: '@catalog:sensory/05' }, async ({ page }, testInfo) => {
  await onPad(page, {}, -0.3)
  await advance(page, 5)
  const shots: Buffer[] = []
  for (let shot = 0; shot < 6; shot += 1) shots.push(await page.screenshot())
  const differences = shots.slice(1).map((shot, index) => compareImages(shot, shots[index]!).fraction)
  const { shown, overlaps } = await page.evaluate((names) => {
    const boxes = names.flatMap((name) => {
      const element = document.querySelector(`#game-shell [data-mx-ui="${name}"], [data-mx-ui="${name}"]`)
      return element === null || element.getClientRects().length === 0 ? [] : [{ name, box: element.getBoundingClientRect() }]
    })
    const pairs = boxes.flatMap((left, index) => boxes.slice(index + 1).filter(({ box }) =>
      Math.min(box.right, left.box.right) - Math.max(box.left, left.box.left) > 0.5
      && Math.min(box.bottom, left.box.bottom) - Math.max(box.top, left.box.top) > 0.5)
      .map((right) => `${left.name} and ${right.name}`))
    return { shown: boxes.map(({ name }) => name), overlaps: pairs }
  }, HUD)
  await testInfo.attach('view', { contentType: 'image/png', body: shots[0]! })
  await record(testInfo, 'still-view', { differences, shown, overlaps })
  // The limit the approved screens are compared with.
  expect.soft(Math.max(...differences), 'change between two pictures of a still view').toBeLessThanOrEqual(MAX_DIFFERENCE)
  expect.soft(shown).toEqual(expect.arrayContaining(['hotbar', 'heart-row', 'shank-row', 'crosshair']))
  expect.soft(overlaps).toEqual([])
  expect(testInfo.errors).toEqual([])
  notJudged('likeness to a reference picture, tile identification, holes and transparency (no approved baseline of a world view)')
})

test('sensory 06: frame time distribution and camera angular velocity', { tag: '@catalog:sensory/06' }, async ({ page }, testInfo) => {
  await onPad(page)
  for (let step = 1; step <= 100; step += 1) {
    await page.mouse.move(640 + step * 6, 360)
    await page.waitForTimeout(50)
  }
  const { samples } = await takeRecording(page)
  const frames = samples.filter((sample, index) => index === 0 || sample.frame !== samples[index - 1]!.frame)
  const intervals = frames.slice(1).map((sample, index) => (sample.ms - frames[index]!.ms) / (sample.frame - frames[index]!.frame))
  const sorted = [...intervals].sort((left, right) => left - right)
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
  await record(testInfo, 'smoothness', {
    frames: sorted.length,
    frameMs: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) },
    yawRadiansPerSecond: frames.slice(1).map((sample, index) => (sample.yaw - frames[index]!.yaw) / ((sample.ms - frames[index]!.ms) / 1000)),
  })
  expect(sorted.length).toBeGreaterThan(0)
  test.skip(true, 'measured and attached; not judged: frame times (80-performance section 2 judges them on the T0 machine only, never on a shared runner) and camera angular velocity (no document limits it)')
})

type CaptureWindow = Window & { __s17Audio?: { readonly stream: MediaStream; readonly chunks: Blob[]; recorder?: MediaRecorder } }

test('sensory 07: sound delay, silence and clipping', { tag: '@catalog:sensory/07' }, async ({ page }, testInfo) => {
  // The game plays into a recorder in place of the speakers, as in `e2e/nightly/audio-recording.recording.ts`.
  await page.addInitScript(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(options?: AudioContextOptions) {
        super(options)
        const destination = this.createMediaStreamDestination()
        Object.defineProperty(this, 'destination', { value: destination })
        const silence = this.createConstantSource()
        const mute = this.createGain()
        mute.gain.value = 0
        silence.connect(mute).connect(destination)
        silence.start()
        ;(window as CaptureWindow).__s17Audio = { stream: destination.stream, chunks: [] }
      }
    }
  })
  await facingZombie(page)
  await page.evaluate(() => {
    const capture = (window as CaptureWindow).__s17Audio
    if (capture === undefined) throw new Error('the game opened no audio context')
    capture.recorder = new MediaRecorder(capture.stream, { mimeType: 'audio/webm;codecs=opus' })
    capture.recorder.addEventListener('dataavailable', ({ data }) => { if (data.size > 0) capture.chunks.push(data) })
    capture.recorder.start(1_000)
  })
  const response = hitResponse(await punchZombie(page))
  await page.waitForTimeout(60_000)
  const { base64, ...sound } = await page.evaluate(async () => {
    const capture = (window as CaptureWindow).__s17Audio!
    const recorder = capture.recorder!
    const stopped = new Promise((resolve) => { recorder.addEventListener('stop', resolve, { once: true }) })
    recorder.stop()
    await stopped
    const bytes = await new Blob(capture.chunks, { type: 'audio/webm' }).arrayBuffer()
    let binary = ''
    for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
    const audio = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(bytes)
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index))
    // The rules of mc-audio's analyzer: silence is under -60 dBFS, clipping is 3 samples running at full scale.
    let clips = 0
    for (const samples of channels) {
      let run = 0
      for (const sample of samples) {
        run = Math.abs(sample) >= 0.999 ? run + 1 : 0
        if (run === 3) clips += 1
      }
    }
    const size = 4_800
    const levels: number[] = []
    for (let from = 0; from + size <= audio.length; from += size) {
      let power = 0
      for (const samples of channels) for (let index = from; index < from + size; index += 1) power += samples[index]! ** 2
      levels.push(10 * Math.log10(power / size / channels.length + 1e-12))
    }
    let longest = 0
    let quiet = 0
    for (const level of levels) {
      quiet = level < -60 ? quiet + 0.1 : 0
      longest = Math.max(longest, quiet)
    }
    return { base64: btoa(binary), secs: audio.duration, clips, longestSilenceSecs: longest, rmsDbfs: levels.filter((_, index) => index % 10 === 0) }
  })
  await testInfo.attach('sound', { contentType: 'audio/webm', body: Buffer.from(base64, 'base64') })
  await record(testInfo, 'sound', { ...sound, response })
  expect.soft(response, 'the player hurt the zombie').not.toBeNull()
  expect.soft(response?.soundMs ?? Number.POSITIVE_INFINITY, 'the sound of a hit, in ms (UX#11)').toBeLessThanOrEqual(100)
  expect.soft(sound.secs, 'recorded seconds').toBeGreaterThan(55)
  // The limits of the nightly recording check (`scripts/status/audio-recording-to-status.ts`).
  expect.soft(sound.longestSilenceSecs, 'longest silence, in seconds').toBeLessThanOrEqual(5)
  expect.soft(sound.clips, 'clipped peaks').toBe(0)
})

test.describe('reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })

  test('sensory 08: view sway and field of view', { tag: '@catalog:sensory/08' }, async ({ page }, testInfo) => {
    await page.goto('/')
    await page.locator('[data-menu-entry="settings"]').click()
    const settings = await page.locator('body').innerText()
    await onPad(page)
    for (const key of ['ControlLeft', 'KeyW']) await page.keyboard.down(key)
    await advance(page, 1)
    for (const key of ['KeyW', 'ControlLeft']) await page.keyboard.up(key)
    const { samples } = await takeRecording(page)
    const scales = [...new Set(samples.map(({ fovScale }) => fovScale))]
    const heights = samples.map(({ feet }) => feet.y)
    await record(testInfo, 'view', { fovScales: scales, heightRange: Math.max(...heights) - Math.min(...heights), settings })
    // 00-foundations section 10: "reduce motion" stops the view from moving on its own.
    expect.soft(scales, 'field of view scales while sprinting').toEqual([1])
    // 30-screens-interrupt S12, screen tab. The screen follows the browser's language.
    for (const label of [/歩くときの画面の揺れ|View bobbing/i, /視野角|Field of view/i]) expect.soft(settings, `the settings offer ${String(label)}`).toMatch(label)
    expect(testInfo.errors).toEqual([])
    notJudged('the sway amplitude and any motion the renderer adds by itself (no read-only observation of the camera, and no document gives an amplitude)')
  })
})

/** The text and touch rules of 00-foundations sections 7, 8 and 10. */
const readability = async (page: Page, screen: string) => {
  const texts = (await readTexts(page)).map((text) => ({ screen, ...text }))
  const targets = (await readTargets(page)).map((target) => ({ screen, ...target }))
  return {
    texts,
    targets,
    faint: texts.filter(({ contrast, px }) => contrast !== null && contrast < (px >= 24 ? 3 : 4.5)),
    tiny: texts.filter(({ px, font }) => px < (/^["']?JetBrains Mono/.test(font) ? 11 : 12)),
    small: targets.filter(({ width, height }) => width < 44 || height < 44),
  }
}

test.describe('touch device', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } })

  test('sensory 09: contrast, font size and touch targets', { tag: '@catalog:sensory/09' }, async ({ page }, testInfo) => {
    await page.goto('/')
    await expect(page.locator('[data-menu-entry="settings"]')).toBeVisible()
    const screens = [await readability(page, 'title')]
    await page.locator('[data-menu-entry="settings"]').click()
    await page.waitForTimeout(500)
    screens.push(await readability(page, 'settings'))
    await startGameSession(page, 's17-touch')
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(0)
    screens.push(await readability(page, 'in game'))
    const all = <Key extends 'texts' | 'targets' | 'faint' | 'tiny' | 'small'>(key: Key) => screens.flatMap((screen) => screen[key] as (typeof screen)[Key][number][])
    await record(testInfo, 'readability', { texts: all('texts'), targets: all('targets') })
    expect(all('texts').length).toBeGreaterThan(0)
    expect(all('targets').length).toBeGreaterThan(0)
    expect.soft(all('faint').map(({ screen, text, contrast, px }) => `${screen}: ${text} ${contrast!.toFixed(2)}:1 at ${String(px)}px`), 'contrast under 4.5:1, or 3:1 from 24px').toEqual([])
    expect.soft(all('tiny').map(({ screen, text, px }) => `${screen}: ${text} ${String(px)}px`), 'text under 12px, or 11px in JetBrains Mono').toEqual([])
    expect.soft(all('small').map(({ screen, name, width, height }) => `${screen}: ${name} ${String(width)}x${String(height)}`), 'touch areas under 44px').toEqual([])
    expect(testInfo.errors).toEqual([])
    const unknown = all('texts').filter(({ contrast }) => contrast === null).length
    if (unknown > 0) notJudged(`the contrast of ${String(unknown)} texts over an image or the world`)
  })
})

/** completion-criteria, progression targets, in seconds of game time. */
const PROGRESSION = [
  ['first log', /_log$/, 30],
  ['wooden pickaxe', /^wooden_pickaxe$/, 150],
  ['stone tools', /^stone_(pickaxe|sword|axe|shovel)$/, 240],
  ['first cooked food', /^cooked_/, 420],
  ['first iron', /^(raw_iron|iron_ore|iron_ingot)$/, 900],
] as const

const holds = ({ items }: Reading, item: RegExp): boolean => items.some((held) => item.test(held))

test('sensory 10: progression from a new world', { tag: '@catalog:sensory/10' }, async ({ page }, testInfo) => {
  test.setTimeout(40 * 60_000)
  await installRecorder(page)
  await startGameSession(page, 's17-progression')
  await lockPointer(page)
  // Game time never runs ahead of the clock, so 25 minutes leave room for a slow renderer.
  const firstHeld = new Map<string, number>()
  let origin: number | undefined
  let played = 0
  // Emptied as it goes: 25 minutes of samples do not fit in one page.
  const collect = async (): Promise<void> => {
    for (const sample of (await takeRecording(page)).samples) {
      origin ??= sample.secs
      played = sample.secs - origin
      for (const [name, item] of PROGRESSION) if (!firstHeld.has(name) && holds(sample, item)) firstHeld.set(name, played)
    }
  }
  let playing = true
  const collecting = (async () => {
    while (playing) {
      await collect()
      await page.waitForTimeout(5_000)
    }
  })()
  const run = await runAutopilot(page, { start: GoalStageId('logs'), end: GoalStageId('iron-ore') }, { maxIntents: 1_000, timeoutMs: 25 * 60_000 })
    .finally(() => { playing = false })
  await collecting
  await collect()
  const reached = PROGRESSION.map(([name, , limit]) => ({ name, limit, secs: firstHeld.get(name) ?? null }))
  await record(testInfo, 'progression', { run, played, reached })
  for (const { name, limit, secs } of reached) {
    expect.soft(secs ?? played, `${name}: ${secs === null ? 'not reached' : 'reached'} after ${String(secs ?? played)} s`).toBeLessThanOrEqual(limit)
  }
  expect(testInfo.errors).toEqual([])
  const missed = reached.filter(({ secs }) => secs === null).map(({ name }) => name)
  test.skip(true, missed.length > 0
    ? `not judged: ${missed.join(', ')} (the autopilot stopped after ${played.toFixed(0)} s: ${run.finished ? 'finished' : run.reason})`
    : 'every documented limit holds; not judged: the time to the first diamond (no document limits it)')
})

const HOSTILE = /^(zombie|skeleton|creeper|spider|enderman|witch|drowned|zombie_villager)$/
/** The first dusk and the dawn after it on the host's clock, where tick 0 is midnight and a day has 24,000 ticks. */
const NIGHT = { from: NIGHT_START_FRACTION * 24_000, to: (1 + NIGHT_END_FRACTION) * 24_000 }

test('sensory 11: one night in the open without equipment', { tag: '@catalog:sensory/11' }, async ({ page }, testInfo) => {
  test.setTimeout(60 * 60_000)
  const { ticks } = padOf().state.time
  await onPad(page)
  const health: { secs: number; tick: number; health: number; near: string[] }[] = []
  const nightEnds = (NIGHT.to - ticks) * TICK_SECS
  let elapsed = 0
  let origin: number | undefined
  while (elapsed < nightEnds && health.at(-1)?.health !== 0) {
    await advance(page, 10)
    for (const sample of (await takeRecording(page)).samples) {
      origin ??= sample.secs
      elapsed = sample.secs - origin
      if (sample.health !== health.at(-1)?.health) {
        health.push({
          secs: elapsed,
          tick: ticks + elapsed / TICK_SECS,
          health: sample.health,
          near: sample.mobs.filter(({ kind, feet }) => HOSTILE.test(kind) && Math.hypot(feet.x - sample.feet.x, feet.z - sample.feet.z) < 16).map(({ kind }) => kind),
        })
      }
    }
  }
  const losses = health.slice(1).map((entry, index) => ({ ...entry, lost: health[index]!.health - entry.health })).filter(({ lost }) => lost > 0)
  await record(testInfo, 'night', { nightEnds, elapsed, health, damage: losses.reduce((sum, { lost }) => sum + lost, 0), died: health.at(-1)?.health === 0 })
  // completion-criteria: no hostile damage before the first dusk.
  expect(losses.filter(({ tick, near }) => tick < NIGHT.from && near.length > 0)).toEqual([])
  // 30 to 50 percent of players die; about 96 nights are needed to know a rate to 10 points, and one run is 19 minutes.
  notJudged('the 30-50% death rate without shelter (one night was played; a rate within 10 points needs about 96)')
})

test('sensory 12: overall enjoyment', { tag: '@catalog:sensory/12' }, () => {
  test.skip(true, 'no agreed proxy: the catalog names no measurement for enjoyment, so a person has to judge it')
})

test('extra 15: a newcomer reaches the first log', { tag: '@catalog:extra/15' }, async ({ browser }, testInfo) => {
  const context = await browser.newContext({ baseURL: E2E_BASE_URL, recordVideo: { dir: testInfo.outputDir } })
  await watchQaStateChanges(context)
  const page = await context.newPage()
  const progress: NoviceProgress = { steps: [], confused: 0 }
  let samples: Reading[] = []
  let stopped = ''
  try {
    await installRecorder(page)
    await autoStartSessions(page)
    await page.goto('/')
    await page.locator('[data-menu-entry="single-player"]').click()
    await page.locator('[data-menu-action="new-world"]').click()
    await page.locator('[data-mx-ui="menu-world-name"]').fill('First minute')
    await page.locator('[data-menu-action="confirm"]').click()
    await page.waitForFunction(() => Number(document.body.getAttribute('data-frames')) > 0, undefined, { timeout: 120_000 })
    const driver = driveNovice(page, await novicePhrases(), progress).then(() => 'the newcomer finished', (error: unknown) => `the newcomer stopped: ${String(error).slice(0, 300)}`)
    // Twice the limit: long enough to see whether the newcomer is late or lost.
    const log = page.waitForFunction(() => {
      const seen = (window as Window & { __s17?: Recording }).__s17?.samples ?? []
      if (seen.some((sample) => sample.items.some((item) => item.endsWith('_log')))) return 'the first log was held'
      return seen.length > 0 && seen.at(-1)!.secs - seen[0]!.secs > 60 ? 'no log within 60 s' : ''
    }, undefined, { timeout: 300_000 }).then((handle) => handle.jsonValue(), (error: unknown) => String(error).slice(0, 300))
    stopped = await Promise.race([driver, log])
    samples = (await takeRecording(page)).samples
  } finally {
    await annotateQaStateChanges(context.pages(), testInfo.annotations)
    await context.close()
    await testInfo.attach('first-minute', { contentType: 'video/webm', path: await page.video()!.path() })
  }
  const log = samples.find((sample) => holds(sample, /_log$/))
  const secs = log === undefined ? null : log.secs - samples[0]!.secs
  await record(testInfo, 'newcomer', { secs, stopped, progress })
  // completion-criteria: the first log within 30 s. 50-verification 2.1 calls 30 s on one goal being lost.
  expect.soft(secs ?? Number.POSITIVE_INFINITY, `seconds to the first log (${stopped})`).toBeLessThanOrEqual(30)
  expect.soft(progress.confused, 'times the newcomer was lost').toBe(0)
})
