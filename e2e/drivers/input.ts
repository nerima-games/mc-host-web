import type { JSHandle, Page } from '@playwright/test'

const lockDiagnostics = new WeakMap<Page, unknown[]>()
const diagnosticState = async (page: Page): Promise<unknown> => page.evaluate(async () => ({
  pointerLock: document.pointerLockElement?.id ?? null,
  look: await window.__NERIMA_GAMES_QA__?.dispatch('gameplay', 'snapshot', 'look'),
}))

export const lockPointer = async (page: Page): Promise<void> => {
  const before = await diagnosticState(page)
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement === document.querySelector('#game-canvas'))
  lockDiagnostics.set(page, [before, await diagnosticState(page)])
}

export const moveLook = async (page: Page, x: number, y: number): Promise<void> => {
  await page.mouse.move(x, y, { steps: 20 })
}

type PoseSnapshot = { pose: { yawRadians: number; pitchRadians: number }; processedFrames: number; appliedMovementX: number; appliedMovementY: number }
type MouseMovePlan = { x: number; y: number; steps: number; index: number }
type MouseTracker = {
  count: number
  x: number
  y: number
  nativeX: number
  nativeY: number
  nativeStartX: number
  nativeStartY: number
  requestedMovement: MouseMovePlan | null
  baseline: PoseSnapshot | null
  arrivalFrame: number | null
  startX: number
  startY: number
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
          const observed = await transport.dispatch('gameplay', 'snapshot', 'look')
          if (observed._tag === 'Failure') throw new Error(JSON.stringify(observed.error))
          const snapshot = observed.value as PoseSnapshot
          const baseline = state.baseline
          if (state.arrivalFrame === null) state.arrivalFrame = snapshot.processedFrames
          else if (baseline !== null && snapshot.processedFrames > state.arrivalFrame
            && snapshot.appliedMovementX - baseline.appliedMovementX === state.x - state.startX
            && snapshot.appliedMovementY - baseline.appliedMovementY === state.y - state.startY) state.pose = snapshot.pose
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
  let pointerX = 640
  let pointerY = 360
  const events = await page.evaluateHandle(() => {
    const movement = new WeakMap<MouseEvent, { x: number; y: number }>()
    const nativeX = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'movementX')!
    const nativeY = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'movementY')!
    const tracker: MouseTracker = {
      count: 0, x: 0, y: 0, nativeX: 0, nativeY: 0, nativeStartX: 0, nativeStartY: 0, requestedMovement: null,
      baseline: null, arrivalFrame: null, startX: 0, startY: 0, pose: null, error: null, pending: false,
      stop: () => {
        window.removeEventListener('mousemove', onMove, true)
        Object.defineProperty(MouseEvent.prototype, 'movementX', nativeX)
        Object.defineProperty(MouseEvent.prototype, 'movementY', nativeY)
      },
    }
    const effectiveMovement = (event: MouseEvent): { x: number; y: number } => {
      const existing = movement.get(event)
      if (existing !== undefined) return existing
      const reportedX = nativeX.get!.call(event) as number
      const reportedY = nativeY.get!.call(event) as number
      const plan = tracker.requestedMovement
      if (plan === null || document.pointerLockElement === null || (reportedX !== 0 && reportedY !== 0)) return { x: reportedX, y: reportedY }
      const index = plan.index
      const x = Math.round(plan.x * (index + 1) / plan.steps) - Math.round(plan.x * index / plan.steps)
      const y = Math.round(plan.y * (index + 1) / plan.steps) - Math.round(plan.y * index / plan.steps)
      const effective = { x: reportedX === 0 ? x : reportedX, y: reportedY === 0 ? y : reportedY }
      movement.set(event, effective)
      plan.index += 1
      if (plan.index >= plan.steps) tracker.requestedMovement = null
      return effective
    }
    Object.defineProperty(MouseEvent.prototype, 'movementX', { ...nativeX, get(this: MouseEvent): number { return effectiveMovement(this).x } })
    Object.defineProperty(MouseEvent.prototype, 'movementY', { ...nativeY, get(this: MouseEvent): number { return effectiveMovement(this).y } })
    const onMove = (event: MouseEvent): void => {
      const reportedX = nativeX.get!.call(event) as number
      const reportedY = nativeY.get!.call(event) as number
      tracker.count += 1
      tracker.nativeX += reportedX
      tracker.nativeY += reportedY
      tracker.x += event.movementX
      tracker.y += event.movementY
    }
    // Playwright sends viewport coordinates; some Chromium pointer-lock events report zero movement for those synthetic moves.
    // The getter applies the plan on first access, before any already-registered page listener reads the event.
    window.addEventListener('mousemove', onMove, true)
    return tracker
  })
  let expected = 0
  const history: unknown[] = []
  const move = async (nextX: number, nextY: number, steps: number): Promise<void> => {
    const movement = { x: nextX - pointerX, y: nextY - pointerY, steps, index: 0 }
    await events.evaluate(async (tracker) => {
      const transport = window.__NERIMA_GAMES_QA__
      if (transport === undefined) throw new Error('missing QA transport')
      const observed = await transport.dispatch('gameplay', 'snapshot', 'look')
      if (observed._tag === 'Failure') throw new Error(JSON.stringify(observed.error))
      tracker.baseline = observed.value as PoseSnapshot
      tracker.startX = tracker.x
      tracker.startY = tracker.y
      tracker.nativeStartX = tracker.nativeX
      tracker.nativeStartY = tracker.nativeY
      tracker.pose = null
      tracker.arrivalFrame = null
      tracker.error = null
    })
    await events.evaluate((tracker, plan) => { tracker.requestedMovement = plan }, movement)
    try {
      await page.mouse.move(nextX, nextY, { steps })
      pointerX = nextX
      pointerY = nextY
      expected += steps
      // Chromium emits mousemove for zero-distance moves; otherwise this wait fails closed.
      const arrived = await page.waitForFunction(({ tracker, count }) => {
        if (tracker.count < count) return false
        return true
      }, { tracker: events, count: expected }, { timeout: 5_000 })
      await arrived.dispose()
    } finally {
      await events.evaluate((tracker) => { tracker.requestedMovement = null })
    }
  }
  const recordDiagnostic = async (attempt: number, requested: { x: number; y: number }): Promise<void> => {
    const observed = await events.evaluate(async (tracker) => ({
      dom: { x: tracker.x - tracker.startX, y: tracker.y - tracker.startY },
      native: { x: tracker.nativeX - tracker.nativeStartX, y: tracker.nativeY - tracker.nativeStartY },
      baseline: tracker.baseline,
      pointerLock: document.pointerLockElement?.id ?? null,
      look: await window.__NERIMA_GAMES_QA__?.dispatch('gameplay', 'snapshot', 'look'),
    }))
    const diagnostic = { lock: lockDiagnostics.get(page), attempt: attempt + 1, requested, observed }
    history.push(diagnostic)
    console.log('lookAt diagnostic', JSON.stringify(diagnostic))
  }
  try {
    let current = await events.evaluate(async (tracker) => {
      const transport = window.__NERIMA_GAMES_QA__
      if (transport === undefined) throw new Error('missing QA transport')
      const observed = await transport.dispatch('gameplay', 'snapshot', 'look')
      if (observed._tag === 'Failure') throw new Error(JSON.stringify(observed.error))
      const snapshot = observed.value as PoseSnapshot
      tracker.baseline = snapshot
      tracker.startX = tracker.x
      tracker.startY = tracker.y
      tracker.nativeStartX = tracker.nativeX
      tracker.nativeStartY = tracker.nativeY
      return snapshot.pose
    })
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const yawDelta = Math.atan2(Math.sin(yaw - current.yawRadians), Math.cos(yaw - current.yawRadians))
      const pitchDelta = pitch - current.pitchRadians
      if (Math.abs(yawDelta) < 0.02 && Math.abs(pitchDelta) < 0.02) return
      x -= yawDelta / 0.0022
      y -= pitchDelta / 0.0022
      const requested = { x: -yawDelta / 0.0022, y: -pitchDelta / 0.0022 }
      try {
        await move(x, y, 10)
      } catch (error) {
        try {
          await recordDiagnostic(attempt, requested)
        } catch (diagnosticError) {
          console.error('lookAt diagnostic recording failed', diagnosticError)
        }
        throw error
      }
      await recordDiagnostic(attempt, requested)
      if (attempt < 19) current = await settledPose(page, events)
    }
    throw new Error(`lookAt did not converge: ${JSON.stringify({ lock: lockDiagnostics.get(page), history })}`)
  } finally {
    await events.evaluate((tracker) => tracker.stop())
    await events.dispose()
  }
}

export const escapePointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => document.exitPointerLock())
}
