import type { CanvasObservation, ConditionEvidence, InputObservation, PlayerObservation, TeleportObservation } from './conditions'
import type { ChunkUploadState } from '@nerima-games/mc-render'
import type { Page } from '@playwright/test'
import type { RenderObservation } from './contract'
import { ringReady } from './readiness'

const RECORDER_KEY = '__PERF_WINDOW_RECORDER__'
const NEIGHBOURS = 1
const UPLOAD_STATES: ReadonlyArray<ChunkUploadState> = ['absent', 'empty', 'failed', 'pending', 'meshed', 'uploaded', 'unobservable']

// The values below come from the page, so each is checked before use.
const property = (value: unknown, key: string): unknown => {
  if (typeof value !== 'object' || value === null) { return null }
  return Reflect.get(value, key)
}
const isUploadState = (value: unknown): value is ChunkUploadState => UPLOAD_STATES.some(state => state === value)
const isColumns = (value: unknown): value is RenderObservation['columns'] =>
  typeof value === 'object' && value !== null && Object.values(value).every(isUploadState)

const decodePlayer = (value: unknown): PlayerObservation | null => {
  const pose = property(value, 'pose')
  const feet = property(pose, 'feetPosition')
  const dead = property(value, 'dead')
  const dimension = property(value, 'dimension')
  const numbers = [property(feet, 'x'), property(feet, 'y'), property(feet, 'z'), property(pose, 'yawRadians'), property(pose, 'pitchRadians'), property(property(value, 'vitals'), 'healthPoints')]
  if (typeof dead !== 'boolean' || typeof dimension !== 'string' || !numbers.every(number => Number.isFinite(number))) { return null }
  const [east, height, south, yaw, pitch, health] = numbers as [number, number, number, number, number, number]
  return { dead, dimension, health, pitch, 'x': east, 'y': height, yaw, 'z': south }
}

/** The value of a successful QA operation, or `null`. */
const dispatch = async (page: Page, { namespace, operation, input }: { namespace: string; operation: string; input: unknown }): Promise<unknown> =>
  page.evaluate(async (request) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }> } | undefined
    const result = await qa?.dispatch(request.namespace, request.operation, request.input)
    if (result && Reflect.get(result, '_tag') === 'Success') { return result.value }
    return null
  }, { input, namespace, operation })

export const readCatalog = async (page: Page): Promise<ReadonlyArray<string> | null> => {
  const value = await dispatch(page, { input: null, namespace: 'runtime', operation: 'qaCatalog' })
  if (!Array.isArray(value) || !value.every(entry => typeof entry === 'string')) { return null }
  return value
}

export const readPlayer = async (page: Page): Promise<PlayerObservation | null> =>
  decodePlayer(await dispatch(page, { input: null, namespace: 'gameplay', operation: 'snapshot' }))

export const readStateChangingCommands = async (page: Page): Promise<number | null> => page.evaluate(() => {
  const count = (Reflect.get(window, '__NERIMA_GAMES_QA__') as { stateChangingQaCommands?: unknown } | undefined)?.stateChangingQaCommands
  if (typeof count === 'number') { return count }
  return null
})

export const readStart = async (page: Page): Promise<ConditionEvidence['start']> => {
  const canvas = await page.evaluate(() => {
    const element = document.querySelector('#game-canvas')
    return { worldSeed: element?.getAttribute('data-world-seed') ?? null, worldSource: element?.getAttribute('data-world-source') ?? null }
  })
  return { ...canvas, player: await readPlayer(page) }
}

/**
 * Whether every column within `distance` of the player has been sent to the GPU,
 * and whether the player's own column and the eight around it have.
 */
export const readReadiness = async (page: Page, distance: number): Promise<{ ready: boolean; near: boolean }> => {
  const value = await dispatch(page, { input: null, namespace: 'perf', operation: 'columns' })
  const columns = property(value, 'columns')
  const center = property(value, 'center')
  const centerX = property(center, 'cx')
  const centerZ = property(center, 'cz')
  if (property(value, 'distance') !== distance || !isColumns(columns) || !Number.isInteger(centerX) || !Number.isInteger(centerZ)) { return { near: false, ready: false } }
  const around = { centerX: centerX as number, centerZ: centerZ as number }
  return { near: ringReady({ columns }, around, NEIGHBOURS), ready: ringReady({ columns }, around, distance) }
}

type WindowRecording = { canvas: ReadonlyArray<CanvasObservation>; input: InputObservation | null }
type PageRecorder = { read: () => { canvas: Array<CanvasObservation>; input: InputObservation }; stop: () => void }

const INPUT_TYPES = ['click', 'keydown', 'keyup', 'mousedown', 'mousemove', 'mouseup', 'pointerdown', 'pointermove', 'pointerup', 'wheel']

/**
 * Records input events and canvas states in the page until `stopWindowRecording`.
 * The page function holds no named inner function: `tsx` would wrap one in a
 * helper that the page does not have.
 */
export const startWindowRecording = async (page: Page): Promise<void> => page.evaluate(({ key, types }) => {
  const canvas = document.querySelector('#game-canvas')
  const recorder = {
    add() {
      this.states.add(JSON.stringify({
        adaptiveQuality: canvas?.getAttribute('data-adaptive-quality') ?? null,
        height: canvas?.getAttribute('height') ?? null,
        renderQuality: canvas?.getAttribute('data-render-quality') ?? null,
        streamRadius: canvas?.getAttribute('data-stream-radius') ?? null,
        width: canvas?.getAttribute('width') ?? null,
      }))
    },
    handleEvent(event: Event) {
      this.input.events += 1
      if (!event.isTrusted) { this.input.untrusted += 1 }
    },
    input: { events: 0, untrusted: 0 },
    // Only distinct states are kept, so a long recording does not grow the heap it is measured beside.
    states: new Set<string>(),
  }
  recorder.add()
  const observer = new MutationObserver(() => { recorder.add() })
  if (canvas) { observer.observe(canvas, { attributeFilter: ['data-adaptive-quality', 'data-render-quality', 'data-stream-radius', 'height', 'width'] }) }
  for (const type of types) { window.addEventListener(type, recorder, true) }
  Reflect.set(window, key, {
    // Methods, not arrow properties: `tsx` wraps the latter too.
    read() { return { canvas: [...recorder.states].map((state): unknown => JSON.parse(state)), input: { ...recorder.input } } },
    stop() {
      observer.disconnect()
      for (const type of types) { window.removeEventListener(type, recorder, true) }
    },
  })
}, { key: RECORDER_KEY, types: INPUT_TYPES })

/** What has been recorded so far; recording goes on. */
export const readWindowRecording = async (page: Page): Promise<WindowRecording> => page.evaluate((key) => {
  const recorder = Reflect.get(window, key) as PageRecorder | undefined
  return recorder?.read() ?? { canvas: [], input: null }
}, RECORDER_KEY)

export const stopWindowRecording = async (page: Page): Promise<WindowRecording> => {
  const recording = await readWindowRecording(page)
  await page.evaluate((key) => { (Reflect.get(window, key) as PageRecorder | undefined)?.stop() }, RECORDER_KEY)
  return recording
}

/** The game's own frame count, and whether the pause screen, which stops it, is up. */
export const readGameLoop = async (page: Page): Promise<{ frames: number; paused: boolean }> => page.evaluate(() => ({
  frames: Number(document.body.getAttribute('data-frames')),
  paused: document.querySelector('[data-pause-action="resume"]')?.checkVisibility() ?? false,
}))

/** Moves the player with the debug command and reads the pose on both sides; the command's own result is ignored. */
export const observeTeleport = async (page: Page, { dx, dz }: { dx: number; dz: number }): Promise<TeleportObservation & { readonly sentAt: number }> => {
  const before = await readPlayer(page)
  const commandsBefore = await readStateChangingCommands(page)
  const sentAt = performance.now()
  await dispatch(page, { input: { dx, dz }, namespace: 'perf.debug', operation: 'teleport' })
  const after = await readPlayer(page)
  return { after, before, commandsAfter: await readStateChangingCommands(page), commandsBefore, dx, dz, sentAt }
}
