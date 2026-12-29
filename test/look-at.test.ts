import type { Page } from '@playwright/test'
import { afterEach, expect, test, vi } from 'vitest'
import { lookAt } from '../e2e/drivers/input'

const harness = (failure?: 'arrival' | 'frame' | 'apply' | 'partial', initialPitch = -1.5) => {
  let pointerY = initialPitch === 0 ? 360 : 1041.8181818
  let actualPitch = initialPitch
  let pendingPitch = actualPitch
  let arrivedPitch = actualPitch
  let frame = 0
  let receivedY = 0
  let appliedMovementY = 0
  let pendingMovementY = 0
  let moves = 0
  let arrivals = 0
  let staleReads = 0
  let framePolls = 0
  let stopped = false
  const tracker = { count: 0, x: 0, y: 0, baseline: null as unknown, arrivalFrame: null as number | null, startX: 0, startY: 0, pose: null as { yawRadians: number; pitchRadians: number } | null, error: null as string | null, pending: false, stop: () => { stopped = true } }
  const snapshot = () => ({ pose: { yawRadians: 0, pitchRadians: actualPitch }, processedFrames: frame, appliedMovementX: 0, appliedMovementY })
  vi.stubGlobal('document', { pointerLockElement: null })
  vi.stubGlobal('window', { __NERIMA_GAMES_QA__: { dispatch: async () => {
    framePolls += 1
    if (failure !== 'frame' && framePolls % 3 === 0) {
      frame += 1
      if (failure !== 'apply') {
        actualPitch = failure === 'partial' ? actualPitch + (arrivedPitch - actualPitch) * 0.9 : arrivedPitch
        appliedMovementY = failure === 'partial' ? receivedY * 0.9 : receivedY
      }
    }
    else staleReads += 1
    return { _tag: 'Success', value: snapshot() }
  } } })
  const page = {
    mouse: {
      move: async (_x: number, y: number) => {
        moves += 1
        pendingMovementY += y - pointerY
        pendingPitch = Math.max(-1.5, Math.min(1.5, pendingPitch - (y - pointerY) * 0.0022))
        pointerY = y
      },
    },
    evaluateHandle: async () => ({ evaluate: async (fn: (value: typeof tracker) => void) => fn(tracker), dispose: async () => {} }),
    waitForFunction: async (predicate: (arg: never) => unknown, argument: unknown) => {
      const isFrame = !('count' in (argument as object))
      for (let poll = 0; poll < 10; poll += 1) {
        if (!isFrame && failure !== 'arrival' && poll === 2) {
          const { count } = argument as { count: number }
          arrivals += count - tracker.count
          tracker.count = count
          tracker.y += pendingMovementY
          receivedY += pendingMovementY
          pendingMovementY = 0
          arrivedPitch = pendingPitch
        }
        const value = predicate((isFrame ? tracker : { ...(argument as object), tracker }) as never)
        if (value) return { jsonValue: async () => await value, dispose: async () => {} }
        await Promise.resolve()
      }
      throw new Error(`${isFrame ? 'frame' : 'arrival'} timeout`)
    },
  } as unknown as Page
  return { page, get actualPitch() { return actualPitch }, get arrivals() { return arrivals }, get receivedY() { return receivedY }, get staleReads() { return staleReads }, get stopped() { return stopped }, get moves() { return moves } }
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

test('accepts a zero-distance mousemove when the view already matches', async () => {
  const rig = harness(undefined, 0)
  await lookAt(rig.page, 0, 0)
  expect(rig.moves).toBe(1)
  expect(rig.arrivals).toBe(1)
  expect(rig.receivedY).toBe(0)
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
    expect(look.value.pose.pitchRadians).toBeCloseTo(0, 5)
  } finally {
    log.mockRestore()
  }
})
