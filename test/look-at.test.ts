import type { Page } from '@playwright/test'
import { afterEach, expect, test, vi } from 'vitest'
import { lookAt } from '../e2e/drivers/input'

const harness = (failure?: 'arrival' | 'frame') => {
  let pointerY = 1041.8181818
  let actualPitch = -1.5
  let pendingPitch = actualPitch
  let arrivedPitch = actualPitch
  let frame = 0
  let arrivals = 0
  let staleReads = 0
  let framePolls = 0
  let stopped = false
  const tracker = { count: 0, frame: null as number | null, pose: null as { yawRadians: number; pitchRadians: number } | null, error: null as string | null, pending: false, stop: () => { stopped = true } }
  const snapshot = () => ({ pose: { yawRadians: 0, pitchRadians: actualPitch }, processedFrames: frame })
  vi.stubGlobal('window', { __NERIMA_GAMES_QA__: { dispatch: async () => {
    framePolls += 1
    if (failure !== 'frame' && framePolls % 3 === 0) { actualPitch = arrivedPitch; frame += 1 }
    else staleReads += 1
    return { _tag: 'Success', value: snapshot() }
  } } })
  const page = {
    mouse: {
      move: async (_x: number, y: number) => {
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
          arrivedPitch = pendingPitch
        }
        const value = predicate((isFrame ? tracker : { ...(argument as object), tracker }) as never)
        if (value) return { jsonValue: async () => await value, dispose: async () => {} }
        await Promise.resolve()
      }
      throw new Error(`${isFrame ? 'frame' : 'arrival'} timeout`)
    },
  } as unknown as Page
  return { page, get actualPitch() { return actualPitch }, get arrivals() { return arrivals }, get staleReads() { return staleReads }, get stopped() { return stopped } }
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
