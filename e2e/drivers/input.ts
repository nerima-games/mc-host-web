import type { JSHandle, Page } from '@playwright/test'

export const lockPointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement === document.querySelector('#game-canvas'))
}

export const moveLook = async (page: Page, x: number, y: number): Promise<void> => {
  await page.mouse.move(x, y, { steps: 20 })
}

type PoseSnapshot = { pose: { yawRadians: number; pitchRadians: number }; processedFrames: number }
type MouseTracker = {
  count: number
  frame: number | null
  pose: PoseSnapshot['pose'] | null
  error: string | null
  pending: boolean
  stop: () => void
}

const settledPose = async (page: Page, tracker: JSHandle<MouseTracker>): Promise<PoseSnapshot['pose']> => {
  const result = await page.waitForFunction((state) => {
    if (state.error !== null) throw new Error(state.error)
    if (state.pose !== null) return state.pose
    if (!state.pending) {
      state.pending = true
      void (async () => {
        try {
          const transport = window.__NERIMA_GAMES_QA__
          if (transport === undefined) throw new Error('missing QA transport')
          const observed = await transport.dispatch('gameplay', 'snapshot', null)
          if (observed._tag === 'Failure') throw new Error(JSON.stringify(observed.error))
          const snapshot = observed.value as PoseSnapshot
          if (state.frame === null) state.frame = snapshot.processedFrames
          else if (snapshot.processedFrames > state.frame) state.pose = snapshot.pose
        } catch (error) {
          state.error = String(error)
        } finally {
          state.pending = false
        }
      })()
    }
    return false
  }, tracker, { timeout: 5_000 })
  try { return await result.jsonValue() as PoseSnapshot['pose'] } finally { await result.dispose() }
}

export const lookAt = async (page: Page, yaw: number, pitch: number): Promise<void> => {
  let x = 640
  let y = 360
  const events = await page.evaluateHandle(() => {
    const tracker: MouseTracker = { count: 0, frame: null, pose: null, error: null, pending: false, stop: () => document.removeEventListener('mousemove', onMove) }
    const onMove = (): void => { tracker.count += 1 }
    document.addEventListener('mousemove', onMove)
    return tracker
  })
  let expected = 0
  const move = async (nextX: number, nextY: number, steps: number): Promise<void> => {
    await page.mouse.move(nextX, nextY, { steps })
    expected += steps
    const arrived = await page.waitForFunction(({ tracker, count }) => {
      if (tracker.count < count) return false
      tracker.frame = null
      tracker.pose = null
      tracker.error = null
      return true
    }, { tracker: events, count: expected }, { timeout: 5_000 })
    await arrived.dispose()
  }
  try {
    await move(x, y, 1)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await settledPose(page, events)
      const yawDelta = Math.atan2(Math.sin(yaw - current.yawRadians), Math.cos(yaw - current.yawRadians))
      const pitchDelta = pitch - current.pitchRadians
      if (Math.abs(yawDelta) < 0.02 && Math.abs(pitchDelta) < 0.02) return
      x -= yawDelta / 0.0022
      y -= pitchDelta / 0.0022
      await move(x, y, 10)
    }
    throw new Error('lookAt did not converge')
  } finally {
    await events.evaluate((tracker) => tracker.stop())
    await events.dispose()
  }
}

export const escapePointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => document.exitPointerLock())
}
