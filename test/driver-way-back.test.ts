import type { Page } from '@playwright/test'
import { BlockAxis, BlockId, blockPosition } from '@nerima-games/mc-kernel'
import { GoalStageId, type AutopilotIntent } from '@nerima-games/mx-gameplay'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runAutopilot } from '../e2e/drivers/autopilot'
import { settleAt } from '../e2e/drivers/navigate'

const START = { x: 0.5, y: 1, z: 0.5 }
const TARGET = blockPosition(BlockAxis(0), BlockAxis(1), BlockAxis(-3))
const BREAK: AutopilotIntent = { _tag: 'Break', target: TARGET }
const FRAME_MS = 16
const WALK_METRES_PER_MS = 0.0043
const SNEAK_METRES_PER_MS = 0.0013
const RADIANS_PER_PIXEL = 0.0022

class FakeMouseEvent {
  private readonly rawX: number
  private readonly rawY: number

  constructor(rawX: number, rawY: number) {
    this.rawX = rawX
    this.rawY = rawY
  }

  get movementX(): number { return this.rawX }
  get movementY(): number { return this.rawY }
}

/** A player on flat ground, moved by the same keys and mouse as the real one. Walls stop only walks to the south. */
const world = { at: START, yaw: 0, pitch: 0, mined: false, picked: false, walled: false }

vi.mock('../e2e/drivers/exec/observation', () => ({
  autopilotObservation: async () => ({
    blocks: world.mined ? [] : [{ position: TARGET, block: BlockId(1) }],
    pose: { feetPosition: world.at, yawRadians: world.yaw, pitchRadians: world.pitch },
  }),
  totalItems: () => (world.picked ? 1 : 0),
}))

const decisions = vi.hoisted(() => ({ made: 0 }))
vi.mock('@nerima-games/mx-gameplay', async (original) => ({
  ...await original<typeof import('@nerima-games/mx-gameplay')>(),
  decideAutopilot: (memory: unknown) => {
    decisions.made += 1
    return decisions.made === 1 ? { _tag: 'Act', memory, intent: BREAK } : { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
  },
}))

const fakePage = (): Page => {
  const keys = new Set<string>()
  let mouse = { x: 640, y: 360 }
  let frame = 0
  let movementX = 0
  let movementY = 0
  let listener: ((event: FakeMouseEvent) => void) | undefined
  vi.stubGlobal('document', {
    pointerLockElement: null,
    addEventListener: (_name: string, callback: typeof listener) => { listener = callback },
    removeEventListener: () => { listener = undefined },
  })
  vi.stubGlobal('MouseEvent', FakeMouseEvent)
  vi.stubGlobal('window', {
    __NERIMA_GAMES_QA__: { dispatch: async () => ({
      _tag: 'Success',
      value: { pose: { yawRadians: world.yaw, pitchRadians: world.pitch }, processedFrames: ++frame, appliedMovementX: movementX, appliedMovementY: movementY },
    }) },
    addEventListener: (_name: string, callback: (event: FakeMouseEvent) => void) => { listener = callback },
    removeEventListener: () => { listener = undefined },
  })
  const pass = (ms: number): void => {
    vi.setSystemTime(Date.now() + ms)
    if (!keys.has('KeyW')) return
    const metres = ms * (keys.has('ShiftLeft') ? SNEAK_METRES_PER_MS : WALK_METRES_PER_MS)
    const z = world.at.z - Math.cos(world.yaw) * metres
    world.at = {
      ...world.at,
      x: world.at.x - Math.sin(world.yaw) * metres,
      z: world.walled && z > world.at.z ? world.at.z : z,
    }
    if (world.mined && world.at.z < -1.5) world.picked = true
  }
  return {
    evaluateHandle: async (fn: () => unknown) => {
      const value = fn()
      return { value, evaluate: async (read: (value: unknown) => unknown) => read(value), dispose: async () => {} }
    },
    waitForFunction: async (fn: (value: unknown) => unknown, arg: unknown) => {
      for (let i = 0; i < 100; i += 1) {
        const input = arg as { tracker?: { value: unknown } }
        const result = fn(input.tracker === undefined ? (arg as { value: unknown }).value : { ...input, tracker: input.tracker.value })
        if (result) return { jsonValue: async () => result, dispose: async () => {} }
        await Promise.resolve()
      }
      throw new Error('mouse observation timed out')
    },
    waitForTimeout: async (ms: number) => { pass(ms) },
    evaluate: async (_read: unknown, command?: string) => {
      if (command === undefined) return true
      pass(FRAME_MS)
      return { pose: { feetPosition: world.at, yawRadians: world.yaw, pitchRadians: world.pitch } }
    },
    keyboard: { down: async (key: string) => { keys.add(key) }, up: async (key: string) => { keys.delete(key) } },
    mouse: {
      move: async (x: number, y: number, options?: { steps: number }) => {
        const dx = Math.round(x) - Math.round(mouse.x)
        const dy = Math.round(y) - Math.round(mouse.y)
        world.yaw -= dx * RADIANS_PER_PIXEL
        world.pitch -= dy * RADIANS_PER_PIXEL
        const steps = options?.steps ?? 1
        for (let step = 0; step < steps; step += 1) {
          const event = new FakeMouseEvent(
            Math.round(dx * (step + 1) / steps) - Math.round(dx * step / steps),
            Math.round(dy * (step + 1) / steps) - Math.round(dy * step / steps),
          )
          movementX += event.movementX
          movementY += event.movementY
          listener?.(event)
        }
        mouse = { x, y }
      },
      down: async () => { world.mined = true },
      up: async () => undefined,
    },
  } as unknown as Page
}

const mineOnce = () => runAutopilot(
  fakePage(),
  { start: GoalStageId('logs'), end: GoalStageId('enter-nether') },
  { maxIntents: 5, timeoutMs: 600_000 },
)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  decisions.made = 0
  Object.assign(world, { at: START, yaw: 0, pitch: 0, mined: false, picked: false, walled: false })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('says that the player got back onto the spot', async () => {
  world.at = { ...START, z: START.z - 0.3 }
  expect(await settleAt(fakePage(), START)).toBe(true)
})

it('says that the player could not get back onto the spot', async () => {
  world.at = { ...START, z: START.z - 0.3 }
  world.walled = true
  expect(await settleAt(fakePage(), START)).toBe(false)
})

it('adds nothing to the record of a dig whose way back is open', async () => {
  expect(await mineOnce()).toEqual({ finished: false, intents: ['Break'], reason: 'NoPlacementSpace' })
})

it('shows in the record of a failed run how far a blocked way back left the player', async () => {
  world.walled = true
  const run = await mineOnce()
  expect(run.intents).toEqual([expect.stringMatching(/^Break\(ended [1-3]\.\d\d from its stance\)$/)])
})
