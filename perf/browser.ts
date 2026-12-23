import { type Environment, classifyBackend } from './environment'
import type { Page } from '@playwright/test'
import type { Rotation } from './verify'

const ZERO = 0
const ONE = 1
const MINUS_ONE = -1
const ROTATION_STEPS = 100
const CANVAS_CENTER_Y = 360
const TWO = 2
const RADIANS_PER_TURN = Math.PI * TWO
const MOUSE_SENSITIVITY = 0.0022
const STEP_MS = 200
// Looking around only has to make each column render once, so it turns quickly.
const SWEEP_STEPS = 40
const SWEEP_STEP_MS = 25
export const CANVAS_CENTER_X = 640
/** Mouse travel of one full turn; positions a whole number of turns apart share the same yaw. */
export const TURN_PIXELS: number = Math.ceil(RADIANS_PER_TURN / MOUSE_SENSITIVITY)
// Far fewer than half a turn between reads, and rare enough not to load the measured frames.
const YAW_SAMPLE_STEPS = 10

export type FrameWindow = {
  readonly requestedMs: number
  readonly timestamps: ReadonlyArray<number>
  readonly startedAt: number
  readonly finishedAt: number
}

export const measureFrameWindow = async (page: Page, durationMs: number): Promise<FrameWindow> => {
  if (!Number.isFinite(durationMs) || durationMs <= ZERO) { throw new Error('duration must be positive and finite') }
  return page.evaluate(`new Promise(resolve => { const timestamps = []; const startedAt = performance.now(); const sample = timestamp => { timestamps.push(timestamp); if (timestamp - timestamps[0] >= ${durationMs}) resolve({ requestedMs: ${durationMs}, timestamps, startedAt, finishedAt: performance.now() }); else requestAnimationFrame(sample); }; requestAnimationFrame(sample); })`)
}

export const readGraphicsEnvironment = async (page: Page, chromeArguments: ReadonlyArray<string>): Promise<Environment> => {
  const info = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
    const debug = gl?.getExtension('WEBGL_debug_renderer_info')
    let renderer: string | null = null
    let vendor: string | null = null
    if (debug) {
      renderer = String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      vendor = String(gl?.getParameter(debug.UNMASKED_VENDOR_WEBGL))
    }
    return { renderer, userAgent: navigator.userAgent, vendor }
  })
  return { ...info, backend: classifyBackend(info.renderer), chromeArguments: [...chromeArguments] }
}

const readYaw = async (page: Page): Promise<number | null> => page.evaluate(async () => {
  await new Promise(resolve => { requestAnimationFrame(() => { requestAnimationFrame(resolve) }) })
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ value?: { pose?: { yawRadians?: unknown } } }> } | undefined
  const result = await qa?.dispatch('gameplay', 'snapshot', null)
  // A failed dispatch carries no value.
  const yaw = result?.value?.pose?.yawRadians
  if (typeof yaw === 'number') { return yaw }
  return null
})

/** Rightward is positive mouse travel. */
export type TurnDirection = typeof ONE | typeof MINUS_ONE

type Turn = {
  readonly startX: number
  readonly direction: TurnDirection
  readonly steps: number
  readonly stepMs: number
}

const turn = async (page: Page, { startX, direction, steps, stepMs }: Turn, onStep: (step: number) => Promise<void>): Promise<void> => {
  const start = performance.now()
  const move = async (step: number): Promise<void> => {
    if (step > steps) { return }
    await page.mouse.move(startX + direction * Math.ceil(step * RADIANS_PER_TURN / MOUSE_SENSITIVITY / steps), CANVAS_CENTER_Y)
    await onStep(step)
    const remaining = start + step * stepMs - performance.now()
    if (remaining > ZERO) { await page.waitForTimeout(remaining) }
    await move(step + ONE)
  }
  await move(ONE)
}

/** One quick turn of the view from the mouse position `startX`. */
export const sweepView = async (page: Page, startX: number, direction: TurnDirection): Promise<void> =>
  turn(page, { direction, startX, stepMs: SWEEP_STEP_MS, steps: SWEEP_STEPS }, async () => Promise.resolve())

/** The measured turn: slow, with the yaw read along the way. */
export const rotateView = async (page: Page, startX: number, direction: TurnDirection): Promise<Rotation> => {
  const yaws: Array<number | null> = [await readYaw(page)]
  await turn(page, { direction, startX, stepMs: STEP_MS, steps: ROTATION_STEPS }, async (step) => {
    if (step % YAW_SAMPLE_STEPS === ZERO) { yaws.push(await readYaw(page)) }
  })
  return { finishedAt: await page.evaluate(() => performance.now()), yaws }
}
