import { type Direction } from './readiness'
import { heapRatio } from './contract'

const ZERO = 0
const ONE = 1
const MILLISECONDS = 1_000
const TELEPORT_DISTANCE = 200
const SOAK_SECONDS = 7_200
const BASELINE_START = 120
const BASELINE_END = 180
const FINAL_START = 7_140
// Around a square: three moves reach new ground and the last one returns to the start.
const DIRECTIONS: ReadonlyArray<Direction> = ['north', 'east', 'south', 'west']
const MOVE_LIMIT_MS = 30_000
const RING_ATTEMPTS = 3
const RING_LIMIT_MS = 60_000

export type ViewSide = 'center' | 'turned'
const OTHER_SIDE: Readonly<Record<ViewSide, ViewSide>> = { center: 'turned', turned: 'center' }

/** Turns the view back and forth between the center and one turn away from it. */
export const makeViewTurner = (sweep: (from: ViewSide) => Promise<void>): { readonly side: () => ViewSide; readonly turn: () => Promise<void> } => {
  let side: ViewSide = 'center'
  return {
    side: () => side,
    turn: async () => {
      await sweep(side)
      side = OTHER_SIDE[side]
    },
  }
}

/**
 * Looks around until every column has rendered, leaves the mouse one turn away
 * from the center, and checks again after settling. The view ends `turned` even
 * on failure, so the measured window always starts from the same mouse position.
 */
export const prepareRing = async (deps: {
  /** Turns once to the other side. */
  readonly sweep: (from: ViewSide) => Promise<void>
  readonly ready: () => Promise<boolean>
  readonly settle: () => Promise<void>
  readonly now: () => number
}): Promise<boolean> => {
  const view = makeViewTurner(deps.sweep)
  const lookAround = async (deadline: number): Promise<boolean> => {
    if (await deps.ready()) { return true }
    if (deps.now() >= deadline) { return false }
    await view.turn()
    return lookAround(deadline)
  }
  const settled = async (): Promise<boolean> => {
    await deps.settle()
    return deps.ready()
  }
  const attempt = async (remaining: number): Promise<boolean> => {
    const looked = await lookAround(deps.now() + RING_LIMIT_MS)
    if (view.side() === 'center') { await view.turn() }
    if (!looked) { return false }
    if (await settled()) { return true }
    return remaining > ONE && attempt(remaining - ONE)
  }
  return attempt(RING_ATTEMPTS)
}

export const offsetOf = (direction: Direction, distance: number): { dx: number; dz: number } => ({
  east: { dx: distance, dz: 0 },
  north: { dx: 0, dz: -distance },
  south: { dx: 0, dz: distance },
  west: { dx: -distance, dz: 0 },
})[direction]

/**
 * Seconds from sending each move until its destination had rendered. A wait that
 * reaches the limit is recorded as the limit, so it fails rather than going missing.
 */
export const measureMovement = async (
  /** Resolves to the clock reading just before the command was sent. */
  teleport: (direction: Direction, distance: number) => Promise<number>,
  /** Resolves to the clock reading when the destination was ready, or `undefined` past the deadline. */
  waitUntilReady: (deadline: number) => Promise<number | undefined>,
): Promise<Record<Direction, number>> => {
  const result = {} as Record<Direction, number>
  const move = async (index: number): Promise<void> => {
    const direction = DIRECTIONS[index]
    if (!direction) { return }
    const sentAt = await teleport(direction, TELEPORT_DISTANCE)
    const deadline = sentAt + MOVE_LIMIT_MS
    const readyAt = await waitUntilReady(deadline) ?? deadline
    result[direction] = (Math.min(readyAt, deadline) - sentAt) / MILLISECONDS
    await move(index + ONE)
  }
  await move(ZERO)
  return result
}

/**
 * Keeps looking around while polling for readiness. The reading is taken when the
 * poll succeeds; the turn in progress still finishes, so the mouse ends on a whole turn.
 */
export const lookUntilReady = async (deps: {
  readonly turn: () => Promise<void>
  readonly ready: () => Promise<boolean>
  readonly pause: () => Promise<void>
  readonly now: () => number
}, deadline: number): Promise<number | undefined> => {
  let done = false
  const look = async (): Promise<void> => {
    if (done) { return }
    await deps.turn()
    await look()
  }
  const poll = async (): Promise<number | undefined> => {
    if (await deps.ready()) { return deps.now() }
    if (deps.now() >= deadline) { return }
    await deps.pause()
    return poll()
  }
  const looking = look()
  // Handled at once, or a turn failing mid-poll is an unhandled rejection; `await` still rejects.
  looking.catch(() => null)
  try {
    return await poll()
  } finally {
    done = true
    await looking
  }
}

export const measureHeap = async (
  waitUntil: (elapsedMs: number) => Promise<void>,
  sampleHeap: () => Promise<number>,
  drive: () => Promise<void>,
): Promise<{ before: Array<number>; after: Array<number>; ratio: number | undefined }> => {
  const before: Array<number> = []
  const after: Array<number> = []
  const sample = async (second: number): Promise<void> => {
    await waitUntil(second * MILLISECONDS)
    await drive()
    if (second >= BASELINE_START && second < BASELINE_END) { before.push(await sampleHeap()) }
    if (second >= FINAL_START) { after.push(await sampleHeap()) }
  }
  await new Promise<void>((resolve, reject) => {
    const step = (second: number): void => {
      if (second >= SOAK_SECONDS) { resolve(); return }
      sample(second).then(() => { step(second + ONE) }, reject)
    }
    step(ZERO)
  })
  await waitUntil(SOAK_SECONDS * MILLISECONDS)
  return { after, before, ratio: heapRatio(before, after) }
}
