import type { Page } from '@playwright/test'
import { afterEach, expect, test, vi } from 'vitest'
import { lookAt } from '../e2e/drivers/input'

const harness = (failure?: 'arrival' | 'frame' | 'apply' | 'partial', initialPitch = 0) => {
  let pointerX = 640
  let pointerY = initialPitch === 0 ? 360 : 1041.8181818
  let actualYaw = 0
  let pendingYaw = actualYaw
  let arrivedYaw = actualYaw
  let actualPitch = initialPitch
  let pendingPitch = actualPitch
  let arrivedPitch = actualPitch
  let frame = 0
  let receivedX = 0
  let receivedY = 0
  let appliedMovementX = 0
  let appliedMovementY = 0
  let pendingMovementX = 0
  let pendingMovementY = 0
  let moves = 0
  let arrivals = 0
  let staleReads = 0
  let framePolls = 0
  let stopped = false
  const tracker = { count: 0, x: 0, y: 0, nativeX: 0, nativeY: 0, nativeStartX: 0, nativeStartY: 0, requestedMovement: null as { x: number; y: number; steps: number; index: number } | null, baseline: null as unknown, arrivalFrame: null as number | null, startX: 0, startY: 0, pose: null as { yawRadians: number; pitchRadians: number } | null, error: null as string | null, pending: false, stop: () => { stopped = true } }
  const snapshot = () => ({ pose: { yawRadians: actualYaw, pitchRadians: actualPitch }, processedFrames: frame, appliedMovementX, appliedMovementY })
  vi.stubGlobal('document', { pointerLockElement: null })
  vi.stubGlobal('window', { __NERIMA_GAMES_QA__: { dispatch: async () => {
    framePolls += 1
    if (failure !== 'frame' && framePolls % 3 === 0) {
      frame += 1
      if (failure !== 'apply') {
        actualYaw = failure === 'partial' ? actualYaw + (arrivedYaw - actualYaw) * 0.9 : arrivedYaw
        actualPitch = failure === 'partial' ? actualPitch + (arrivedPitch - actualPitch) * 0.9 : arrivedPitch
        appliedMovementX = failure === 'partial' ? receivedX * 0.9 : receivedX
        appliedMovementY = failure === 'partial' ? receivedY * 0.9 : receivedY
      }
    }
    else staleReads += 1
    return { _tag: 'Success', value: snapshot() }
  } } })
  const page = {
    mouse: {
      move: async (x: number, y: number) => {
        moves += 1
        const nativeMovementX = document.pointerLockElement === null ? x - pointerX : 0
        const nativeMovementY = document.pointerLockElement === null ? y - pointerY : 0
        const movementX = document.pointerLockElement !== null ? tracker.requestedMovement?.x ?? nativeMovementX : nativeMovementX
        const movementY = document.pointerLockElement !== null ? tracker.requestedMovement?.y ?? nativeMovementY : nativeMovementY
        pendingMovementX += movementX
        pendingMovementY += movementY
        pendingYaw -= movementX * 0.0022
        pendingPitch = Math.max(-1.5, Math.min(1.5, pendingPitch - movementY * 0.0022))
        pointerX = x
        pointerY = y
      },
    },
    evaluateHandle: async () => ({ evaluate: async (fn: (value: typeof tracker, arg?: unknown) => unknown, arg?: unknown) => await fn(tracker, arg), dispose: async () => {} }),
    waitForFunction: async (predicate: (arg: never) => unknown, argument: unknown) => {
      const isFrame = !('count' in (argument as object))
      for (let poll = 0; poll < 10; poll += 1) {
        if (!isFrame && failure !== 'arrival' && poll === 2) {
          const { count } = argument as { count: number }
          arrivals += count - tracker.count
          tracker.count = count
          tracker.x += pendingMovementX
          tracker.y += pendingMovementY
          receivedX += pendingMovementX
          receivedY += pendingMovementY
          pendingMovementX = 0
          pendingMovementY = 0
          arrivedYaw = pendingYaw
          arrivedPitch = pendingPitch
        }
        const value = predicate((isFrame ? tracker : { ...(argument as object), tracker }) as never)
        if (value) return { jsonValue: async () => await value, dispose: async () => {} }
        await Promise.resolve()
      }
      throw new Error(`${isFrame ? 'frame' : 'arrival'} timeout`)
    },
  } as unknown as Page
  return { page, get actualYaw() { return actualYaw }, get actualPitch() { return actualPitch }, get arrivals() { return arrivals }, get receivedX() { return receivedX }, get receivedY() { return receivedY }, get staleReads() { return staleReads }, get stopped() { return stopped }, get moves() { return moves } }
}

afterEach(() => vi.unstubAllGlobals())

test('waits for delayed input and a frame before accepting the pose', async () => {
  const rig = harness()
  await lookAt(rig.page, 0, -1.5)
  expect(rig.actualPitch).toBeCloseTo(-1.5, 2)
  expect(rig.arrivals).toBeGreaterThan(1)
  expect(rig.staleReads).toBeGreaterThanOrEqual(2)
  expect(rig.stopped).toBe(true)
})

test.each(['arrival', 'frame'] as const)('fails when %s does not advance', async (failure) => {
  const rig = harness(failure)
  await expect(lookAt(rig.page, 0, -1.5)).rejects.toThrow(`${failure} timeout`)
  expect(rig.stopped).toBe(true)
})

test('fails when the inventory prevents the mouse input from being applied', async () => {
  const rig = harness('apply')
  await expect(lookAt(rig.page, 0, -1.5)).rejects.toThrow('frame timeout')
})

test('fails when only part of the mouse input is applied', async () => {
  const rig = harness('partial', 0)
  await expect(lookAt(rig.page, 0, -0.15)).rejects.toThrow('frame timeout')
})

test('skips the zero-distance mousemove when the view already matches', async () => {
  const rig = harness(undefined, 0)
  await lookAt(rig.page, 0, 0)
  expect(rig.moves).toBe(0)
  expect(rig.arrivals).toBe(0)
  expect(rig.receivedY).toBe(0)
})

test('uses the requested delta when pointer lock reports zero native movement', async () => {
  const rig = harness(undefined, 0)
  vi.stubGlobal('document', { pointerLockElement: { id: 'game-canvas' } })
  await lookAt(rig.page, Math.PI / 2, -1.5)
  expect(rig.actualYaw).toBeCloseTo(Math.PI / 2, 2)
  expect(rig.actualPitch).toBeCloseTo(-1.5, 2)
  expect(rig.receivedX).toBeLessThan(-600)
  expect(rig.receivedY).toBeGreaterThan(600)
})

test('logs requested and observed movement for each correction', async () => {
  const rig = harness()
  vi.stubGlobal('document', { pointerLockElement: { id: 'game-canvas' } })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await lookAt(rig.page, 0, -1.5)
    const records = log.mock.calls
      .filter(([label]) => label === 'lookAt diagnostic')
      .map(([, value]) => JSON.parse(String(value)) as {
        attempt: number
        requested: { x: number; y: number }
        observed: {
          dom: { x: number; y: number }
          pointerLock: string | null
          look: unknown
        }
      })
    const correction = records.find(({ attempt }) => attempt === 1)
    expect(correction).toBeDefined()
    if (correction === undefined) throw new Error('missing correction diagnostic')
    expect(correction.requested.x).toBeCloseTo(0, 6)
    expect(correction.requested.y).toBeGreaterThan(0)
    expect(correction.observed.dom.y).toBeCloseTo(correction.requested.y, 3)
    expect(correction.observed.pointerLock).toBe('game-canvas')
    expect(correction.observed.look).toMatchObject({
      _tag: 'Success',
      value: { pose: { yawRadians: 0 } },
    })
    const look = correction.observed.look as { value: { pose: { pitchRadians: number } } }
    expect(look.value.pose.pitchRadians).toBeCloseTo(-1.5, 5)
  } finally {
    log.mockRestore()
  }
})

test('the pointer-lock movement getter supplies a nonzero requested correction to an earlier listener', async () => {
  class SyntheticMouseEvent {
    private readonly rawX: number
    private readonly rawY: number
    constructor(rawX: number, rawY: number) {
      this.rawX = rawX
      this.rawY = rawY
    }
    get rawMovementX(): number { return this.rawX }
    get movementX(): number { return this.rawX }
    get movementY(): number { return this.rawY }
  }
  const listeners = new Set<(event: SyntheticMouseEvent) => void>()
  let applicationMovementX = 0
  let nativeMovementX = 0
  const fakeWindow = {
    __NERIMA_GAMES_QA__: { dispatch: async () => ({ _tag: 'Success', value: { pose: { yawRadians: 0, pitchRadians: 0 }, processedFrames: 1, appliedMovementX: 0, appliedMovementY: 0 } }) },
    addEventListener: (_name: string, listener: (event: SyntheticMouseEvent) => void) => { listeners.add(listener) },
    removeEventListener: (_name: string, listener: (event: SyntheticMouseEvent) => void) => { listeners.delete(listener) },
  }
  listeners.add((event) => { applicationMovementX += event.movementX })
  vi.stubGlobal('MouseEvent', SyntheticMouseEvent)
  vi.stubGlobal('document', { pointerLockElement: { id: 'game-canvas' } })
  vi.stubGlobal('window', fakeWindow)
  let x = 640
  let y = 360
  const page = {
    evaluateHandle: async (initialize: () => unknown) => {
      const value = initialize() as { count: number }
      return { value, evaluate: async (fn: (state: unknown, argument?: unknown) => unknown, argument?: unknown) => await fn(value, argument), dispose: async () => {} }
    },
    mouse: { move: async (nextX: number, nextY: number, options: { steps: number }) => {
      const dx = nextX - x
      const dy = nextY - y
      for (let step = 0; step < options.steps; step += 1) {
        const event = new SyntheticMouseEvent(0, 0)
        nativeMovementX += event.rawMovementX
        for (const listener of listeners) listener(event)
      }
      x = nextX
      y = nextY
      expect(dx).toBeLessThan(-600)
      expect(dy).toBe(0)
    } },
    waitForFunction: async (predicate: (argument: never) => unknown, argument: unknown) => {
      if (typeof argument === 'object' && argument !== null && 'tracker' in argument) {
        const call = argument as { tracker: { value: unknown }; count: number }
        expect(predicate({ ...call, tracker: call.tracker.value } as never)).toBe(true)
        return { dispose: async () => {} }
      }
      throw new Error('stop after the pointer-lock getter probe')
    },
  } as unknown as Page
  await expect(lookAt(page, Math.PI / 2, 0)).rejects.toThrow('stop after the pointer-lock getter probe')
  expect(nativeMovementX).toBe(0)
  expect(applicationMovementX).toBeLessThan(-600)
})
