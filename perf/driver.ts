const ZERO = 0
const ONE = 1
const TWO = 2
const MOUSE_SENSITIVITY = 0.0022
const ARRIVAL_BLOCKS = 4
const HEADING_TOLERANCE = 0.05
const WALK_PITCH = -0.16
const MINE_PITCH = -0.9
const MINE_HOLD_MS = 1_500
const INPUT_GAP_MS = 200
const LOOK_STEPS = 20
const LOOK_STEP_MS = 50
// Steps are a second apart, so this is a few seconds without half a block of progress.
const STUCK_STEPS = 3
const PROGRESS_BLOCKS = 0.5
const FULL_TURN = Math.PI * TWO

/** The start of a new world and a land chunk (7, -1), walked back and forth. */
export const WAYPOINTS = [{ 'x': 120, 'z': -8 }, { 'x': 8, 'z': 32 }] as const

export type DriverView = {
  readonly 'x': number
  readonly 'z': number
  readonly yaw: number
  readonly pitch: number
  readonly dead: boolean
  readonly paused: boolean
  readonly inventoryOpen: boolean
  readonly pointerLocked: boolean
}

/** Everything the driver can do is something a player can do. */
export type DriverIo = {
  readonly observe: () => Promise<DriverView | null>
  /** Moves the mouse relative to where it is. */
  readonly turn: (dx: number, dy: number) => Promise<void>
  readonly setKey: (code: string, down: boolean) => Promise<void>
  readonly setButton: (button: 'left' | 'right', down: boolean) => Promise<void>
  readonly click: (target: 'respawn' | 'resume' | 'canvas') => Promise<void>
  readonly wait: (ms: number) => Promise<void>
}

export type Driver = {
  readonly step: () => Promise<void>
  readonly release: () => Promise<void>
  readonly waypoints: () => number
  readonly deaths: () => number
}

const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle))
// Moving the mouse right or down lowers the yaw or pitch.
const pixels = (radians: number): number => Math.round(-radians / MOUSE_SENSITIVITY)

type Hands = {
  readonly hold: (code: string, down: boolean) => Promise<void>
  readonly release: () => Promise<void>
  readonly press: (code: string) => Promise<void>
  /** Once a lap: look around, change a block so there is something to save, and open the inventory. */
  readonly lap: (pitch: number) => Promise<void>
}

const lookAround = async (io: DriverIo, remaining: number): Promise<void> => {
  if (remaining <= ZERO) { return }
  await io.turn(pixels(-FULL_TURN / LOOK_STEPS), ZERO)
  await io.wait(LOOK_STEP_MS)
  await lookAround(io, remaining - ONE)
}

const use = async (io: DriverIo, button: 'left' | 'right', ms: number): Promise<void> => {
  await io.setButton(button, true)
  await io.wait(ms)
  await io.setButton(button, false)
  await io.wait(INPUT_GAP_MS)
}

const makeHands = (io: DriverIo): Hands => {
  const held = new Set<string>()
  const hold = async (code: string, down: boolean): Promise<void> => {
    if (held.has(code) === down) { return }
    if (down) {
      held.add(code)
    } else {
      held.delete(code)
    }
    await io.setKey(code, down)
  }
  const release = async (): Promise<void> => {
    await Promise.all([...held].map((code) => hold(code, false)))
  }
  const press = async (code: string): Promise<void> => {
    await io.setKey(code, true)
    await io.setKey(code, false)
    await io.wait(INPUT_GAP_MS)
  }
  const lap = async (pitch: number): Promise<void> => {
    await release()
    await lookAround(io, LOOK_STEPS)
    await io.turn(ZERO, pixels(MINE_PITCH - pitch))
    await use(io, 'left', MINE_HOLD_MS)
    await use(io, 'right', INPUT_GAP_MS)
    await io.turn(ZERO, pixels(WALK_PITCH - MINE_PITCH))
    await press('KeyE')
    await press('KeyE')
  }
  return { hold, lap, press, release }
}

type Walker = { readonly walk: (view: DriverView) => Promise<void>; readonly waypoints: () => number }

/** Jumps and alternates sides while the distance to the goal stops shrinking. */
const makeUnstick = (hands: Hands): { readonly reset: () => void; readonly toward: (distance: number) => Promise<void> } => {
  let best = Number.POSITIVE_INFINITY
  let stuck = ZERO
  let strafeLeft = false
  const reset = (): void => {
    best = Number.POSITIVE_INFINITY
    stuck = ZERO
  }
  const count = (distance: number): void => {
    if (distance < best - PROGRESS_BLOCKS) {
      best = distance
      stuck = ZERO
    } else {
      stuck += ONE
    }
  }
  const toward = async (distance: number): Promise<void> => {
    count(distance)
    const blocked = stuck >= STUCK_STEPS
    if (blocked && stuck % STUCK_STEPS === ZERO) { strafeLeft = !strafeLeft }
    await hands.hold('Space', blocked)
    await hands.hold('KeyA', blocked && strafeLeft)
    await hands.hold('KeyD', blocked && !strafeLeft)
  }
  return { reset, toward }
}

const makeWalker = (io: DriverIo, hands: Hands): Walker => {
  const unstick = makeUnstick(hands)
  let passed = ZERO
  const arrive = async (pitch: number): Promise<void> => {
    passed += ONE
    unstick.reset()
    await hands.lap(pitch)
  }
  const walk = async (view: DriverView): Promise<void> => {
    const goal = WAYPOINTS[passed % WAYPOINTS.length]!
    const distance = Math.hypot(goal.x - view.x, goal.z - view.z)
    if (distance <= ARRIVAL_BLOCKS) {
      await arrive(view.pitch)
      return
    }
    // Yaw zero faces negative z.
    const heading = wrap(Math.atan2(view.x - goal.x, view.z - goal.z) - view.yaw)
    if (Math.abs(heading) > HEADING_TOLERANCE) { await io.turn(pixels(heading), ZERO) }
    await hands.hold('KeyW', true)
    await unstick.toward(distance)
  }
  return { walk, waypoints: () => passed }
}

/** Leaves whatever screen is in the way; `false` when there is none. */
const recover = async (io: DriverIo, hands: Hands, view: DriverView): Promise<boolean> => {
  if (!view.dead && !view.inventoryOpen && !view.paused && view.pointerLocked) { return false }
  await hands.release()
  if (view.dead) {
    await io.click('respawn')
  } else if (view.inventoryOpen) {
    await hands.press('KeyE')
  } else if (view.paused) {
    await io.click('resume')
  } else {
    // Another overlay can cover the canvas; Escape closes it.
    await io.click('canvas').catch(() => hands.press('Escape'))
  }
  return true
}

export const makeDriver = (io: DriverIo): Driver => {
  const hands = makeHands(io)
  const walker = makeWalker(io, hands)
  let deaths = ZERO
  let dead = false
  return {
    deaths: () => deaths,
    release: hands.release,
    step: async () => {
      const view = await io.observe()
      if (!view) { return }
      if (view.dead && !dead) { deaths += ONE }
      ;({ dead } = view)
      if (!await recover(io, hands, view)) { await walker.walk(view) }
    },
    waypoints: walker.waypoints,
  }
}
