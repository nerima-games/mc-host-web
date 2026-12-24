import type { Page } from '@playwright/test'

type Vec = { readonly x: number; readonly y: number; readonly z: number }

/** What one read of the game shows, stamped with the host's frame count and simulation clock. */
export type Reading = {
  readonly ms: number
  readonly frame: number
  readonly secs: number
  readonly feet: Vec
  readonly yaw: number
  readonly pitch: number
  readonly health: number
  readonly breaks: number
  readonly progress: number | null
  readonly fovScale: number
  readonly items: readonly string[]
  readonly mobs: readonly { readonly id: string; readonly kind: string; readonly feet: Vec; readonly health: number }[]
  readonly hitMarker: boolean
  readonly damageEdge: string | null
  readonly cues: readonly string[]
}

export type Recording = { readonly samples: Reading[]; readonly inputs: (Reading & { readonly type: string })[] }

type RecorderWindow = Window & { __s17?: Recording; __s17Secs?: number }

/** Reads the game once per animation frame, and at each key press, button press and mouse move. */
const install = (): void => {
  type Snapshot = {
    pose: { feetPosition: Vec; yawRadians: number; pitchRadians: number }
    environmentalContact: { simulationElapsedSecs: number }
    vitals: { healthPoints: number }
    inventory: { slots: ({ item: string } | null)[] }
    entities: { id: string; kind: string; feetPosition: Vec; healthPoints: number }[]
  }
  const recording: Recording = { samples: [], inputs: [] }
  ;(window as RecorderWindow).__s17 = recording
  const read = async (): Promise<Reading | undefined> => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) return undefined
    const [game, audio] = await Promise.all([transport.dispatch('gameplay', 'snapshot', null), transport.dispatch('audio', 'snapshot', null)])
    if (game._tag === 'Failure' || audio._tag === 'Failure') return undefined
    const { pose, environmentalContact, vitals, inventory, entities } = game.value as Snapshot
    const { captions } = audio.value as { captions: { cueId: string; atSecs: number }[] }
    const canvas = document.querySelector('#game-canvas')
    const bar = document.querySelector('[data-mx-ui="crosshair-progress"]')
    return {
      ms: performance.now(),
      frame: Number(document.body.getAttribute('data-frames')),
      secs: environmentalContact.simulationElapsedSecs,
      feet: { x: pose.feetPosition.x, y: pose.feetPosition.y, z: pose.feetPosition.z },
      yaw: pose.yawRadians,
      pitch: pose.pitchRadians,
      health: vitals.healthPoints,
      breaks: Number(canvas?.getAttribute('data-breaks-completed') ?? 0),
      progress: bar === null || bar.hasAttribute('hidden') ? null : Number(bar.getAttribute('aria-valuenow')),
      fovScale: Number(canvas?.getAttribute('data-fov-scale') ?? 1),
      items: [...new Set(inventory.slots.flatMap((slot) => slot === null ? [] : [slot.item]))],
      mobs: entities.map(({ id, kind, feetPosition, healthPoints }) =>
        ({ id, kind, feet: { x: feetPosition.x, y: feetPosition.y, z: feetPosition.z }, health: healthPoints })),
      hitMarker: document.querySelector('[data-mx-ui="crosshair"]')?.hasAttribute('data-crosshair-hit') ?? false,
      damageEdge: document.querySelector('[data-mx-ui="damage-direction"]')?.getAttribute('data-direction') ?? null,
      cues: captions.map(({ cueId, atSecs }) => `${cueId}@${String(atSecs)}`),
    }
  }
  for (const type of ['keydown', 'mousedown', 'mousemove']) {
    addEventListener(type, () => {
      void read().then((reading) => { if (reading !== undefined) recording.inputs.push({ ...reading, type }) })
    }, true)
  }
  let reading = false
  const tick = (): void => {
    if (!reading) {
      reading = true
      void read().then((sample) => {
        if (sample === undefined) return
        recording.samples.push(sample)
        ;(window as RecorderWindow).__s17Secs = sample.secs
      }).finally(() => { reading = false })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

const recorded = new WeakSet<Page>()

/** Call before the page loads the game. A page keeps its recorder over reloads. */
export const installRecorder = async (page: Page): Promise<void> => {
  if (recorded.has(page)) return
  recorded.add(page)
  await page.addInitScript(install)
}

/** Everything recorded since the last call. */
export const takeRecording = (page: Page): Promise<Recording> => page.evaluate(() => {
  const recording = (window as RecorderWindow).__s17
  if (recording === undefined) throw new Error('the recorder is not installed')
  return { samples: recording.samples.splice(0), inputs: recording.inputs.splice(0) }
})

const lastSecs = (page: Page): Promise<number> => page.evaluate(() => (window as RecorderWindow).__s17Secs ?? 0)

/** Lets the simulation run for `secs` of its own clock, whatever the renderer's speed. */
export const advance = async (page: Page, secs: number): Promise<void> => {
  const target = await lastSecs(page) + secs
  // A renderer at 2 frames a second still keeps up, and one that does not is a failure.
  await page.waitForFunction((wanted) => ((window as RecorderWindow).__s17Secs ?? 0) >= wanted, target, { timeout: 30_000 + secs * 4_000 })
}
