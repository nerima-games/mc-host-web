import { expect, type Page } from '@playwright/test'
import type { BlockStateValues, BlockType } from '@nerima-games/mc-kernel'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type BlockAt, type Scene, type SceneBlock } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

const BASE = 'F01'
export const NOON_TICKS = 12_000

/** The layer a platform's player stands on, high above the terrain. */
export const Y = 200

export type Dimension = SceneBlock['dimension']
export type Snapshot = {
  readonly dimension: Dimension
  readonly pose: { readonly feetPosition: BlockAt; readonly yawRadians: number; readonly pitchRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: SessionState['vitals']
  readonly dead: boolean
  readonly weather: SessionState['weather']
  readonly inventory: {
    readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null>
    readonly durability: ReadonlyArray<{ readonly current: number; readonly max: number } | null>
    readonly equipment: unknown
  }
  readonly containerStorage: SessionState['containerStorage']
  readonly farming: { readonly crops: SessionState['crops']['crops'] }
  readonly entities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly feetPosition: BlockAt
    readonly healthPoints: number
    readonly item?: string
    readonly count?: number
  }>
}

export const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
export const elapsed = async (page: Page): Promise<number> => (await snapshot(page)).environmentalContact.simulationElapsedSecs

/** Reads until `accept` holds or `secs` simulated seconds pass, and returns the last value either way. */
export const within = async <T>(page: Page, secs: number, read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> => {
  const deadline = await elapsed(page) + secs
  const last = await waitForSimulationProgress(
    page,
    async () => {
      // The clock is read first, so a value past the deadline is never counted as in time.
      const now = await elapsed(page)
      const value = await read()
      return { frames: Number(await page.locator('body').getAttribute('data-frames')), value: { now, value } }
    },
    ({ now, value }) => accept(value) || now >= deadline,
    { description: `${String(secs)} simulated seconds` },
  )
  return last.value
}

export const advance = (page: Page, secs: number): Promise<number> => within(page, secs, () => elapsed(page), () => false)

export const cell = (x: number, z: number, y: number = Y): BlockAt => ({ x, y, z })
export const put = (at: BlockAt, block: BlockType, state?: BlockStateValues, dimension: Dimension = 'overworld'): SceneBlock =>
  ({ dimension, at, block, ...(state === undefined ? {} : { state }) })
export const fill = (from: BlockAt, to: BlockAt, block: BlockType, dimension: Dimension = 'overworld'): SceneBlock[] => {
  const blocks: SceneBlock[] = []
  for (let x = from.x; x <= to.x; x += 1) {
    for (let y = from.y; y <= to.y; y += 1) {
      for (let z = from.z; z <= to.z; z += 1) blocks.push(put({ x, y, z }, block, undefined, dimension))
    }
  }
  return blocks
}

export type Platform = Omit<Scene, 'state'> & {
  readonly player: { readonly x: number; readonly z: number; readonly y?: number }
  readonly floor?: BlockType
  readonly state?: Partial<SessionState>
}

export const baseState = (): SessionState => {
  const base = readFixture(BASE)
  return savedWorld(base.records, base.sessionId).state
}

/** Opens a 16 x 16 platform in the sky holding `platform.blocks`, with the player on it and the pointer locked. */
export const openPlatform = async (page: Page, { player, floor, state, blocks, ...scene }: Platform): Promise<void> => {
  const base = baseState()
  const dimension = state?.dimension ?? 'overworld'
  await openScene(page, BASE, {
    ...scene,
    blocks: [...fill(cell(0, 0, Y - 1), cell(15, 15, Y - 1), floor ?? 'stone', dimension), ...(blocks ?? [])],
    state: {
      player: { feetPosition: { x: player.x, y: player.y ?? Y, z: player.z }, yawRadians: Math.PI / 4, pitchRadians: 0 } as SessionState['player'],
      time: { ...base.time, ticks: NOON_TICKS },
      ...state,
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
}

export const click = async (page: Page, target: BlockAt, button: 'left' | 'right' = 'right'): Promise<void> => {
  await lookAtPoint(page, target)
  await page.mouse.down({ button })
  await advance(page, 0.05)
  await page.mouse.up({ button })
}

/** Right-clicks the top of the block below `at`, which places the held block at `at` or uses the held item there. */
export const useOnto = (page: Page, at: BlockAt): Promise<void> => click(page, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 })

export const countItem = ({ inventory }: Snapshot, item: string): number =>
  inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** One sound the game started: what plays it, where it is panned, and how loud it came out on each side. */
export type Voice = {
  readonly source: 'buffer' | 'oscillator' | 'media' | 'unknown'
  readonly loop: boolean
  readonly secs: number | null
  readonly pan: number
  readonly left: number
  readonly right: number
}
export type Sound = { readonly voices: ReadonlyArray<Voice>; readonly output: number; readonly oscillators: number }

type Meter = { left: number; right: number; readonly read: () => void }
type AudioWindow = Window & { __catalogSound?: () => Sound }

/**
 * Meters every sound on its way to the speakers and the sum of them. Nothing is
 * rerouted: each meter hangs beside the connection the game makes. Call it before
 * the page opens; the browser itself runs muted.
 */
export const meterSound = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, target: AudioNode | AudioParam, output?: number, input?: number) => AudioNode
    const into = new WeakMap<AudioNode, AudioNode>()
    const voices: { readonly panner: StereoPannerNode; readonly meter: Meter }[] = []
    const outputs: Meter[] = []
    let oscillators = 0
    const meterOf = (node: AudioNode): Meter => {
      const splitter = node.context.createChannelSplitter(2)
      connect.call(node, splitter)
      const sides = [0, 1].map((channel) => {
        const analyser = node.context.createAnalyser()
        // Two thirds of a second, so that a slow frame between two readings loses nothing.
        analyser.fftSize = 32_768
        connect.call(splitter, analyser, channel)
        return analyser
      })
      const samples = new Float32Array(32_768)
      const meter: Meter = {
        left: 0,
        right: 0,
        read: () => {
          const [left, right] = sides.map((analyser) => {
            analyser.getFloatTimeDomainData(samples)
            return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
          })
          meter.left = Math.max(meter.left, left!)
          meter.right = Math.max(meter.right, right!)
        },
      }
      return meter
    }
    AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode | AudioParam, output?: number, input?: number) {
      if (target instanceof AudioNode) {
        into.set(target, this)
        if (target instanceof AudioDestinationNode) outputs.push(meterOf(this))
        if (this instanceof StereoPannerNode) voices.push({ panner: this, meter: meterOf(this) })
      }
      return target instanceof AudioNode
        ? connect.call(this, target, output ?? 0, input ?? 0)
        : connect.call(this, target, output ?? 0)
    } as typeof AudioNode.prototype.connect
    const createOscillator = BaseAudioContext.prototype.createOscillator
    BaseAudioContext.prototype.createOscillator = function () {
      oscillators += 1
      return createOscillator.call(this)
    }
    const read = (): void => { for (const meter of [...outputs, ...voices.map((voice) => voice.meter)]) meter.read() }
    window.setInterval(read, 250)
    const win = window as AudioWindow
    win.__catalogSound = () => {
      read()
      const heard = voices.map(({ panner, meter }): Voice => {
        const gain = into.get(panner)
        const source = gain === undefined ? undefined : into.get(gain)
        return {
          source: source instanceof AudioBufferSourceNode ? 'buffer'
            : source instanceof OscillatorNode ? 'oscillator'
              : source instanceof MediaElementAudioSourceNode ? 'media' : 'unknown',
          loop: source instanceof AudioBufferSourceNode && source.loop,
          secs: source instanceof AudioBufferSourceNode ? source.buffer?.duration ?? null : null,
          pan: panner.pan.value,
          left: meter.left,
          right: meter.right,
        }
      })
      return { voices: heard, output: Math.max(0, ...outputs.map(({ left, right }) => Math.max(left, right))), oscillators }
    }
  })
}

export const sound = (page: Page): Promise<Sound> => page.evaluate(() => (window as AudioWindow).__catalogSound!())

export const peak = ({ left, right }: Voice): number => Math.max(left, right)

/** A track plays for minutes; every effect is over within seconds. */
export const isMusic = ({ source, secs }: Voice): boolean => source === 'media' || (secs !== null && secs > 20)
