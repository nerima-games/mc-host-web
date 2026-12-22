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
const DIRECTIONS: ReadonlyArray<Direction> = ['north', 'south', 'east', 'west']
const RING_ATTEMPTS = 3
const RING_LIMIT_MS = 60_000

export type ViewSide = 'center' | 'turned'
const OTHER_SIDE: Readonly<Record<ViewSide, ViewSide>> = { center: 'turned', turned: 'center' }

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
  let side: ViewSide = 'center'
  const sweep = async (): Promise<void> => {
    await deps.sweep(side)
    side = OTHER_SIDE[side]
  }
  const lookUntilReady = async (deadline: number): Promise<boolean> => {
    if (await deps.ready()) { return true }
    if (deps.now() >= deadline) { return false }
    await sweep()
    return lookUntilReady(deadline)
  }
  const settled = async (): Promise<boolean> => {
    await deps.settle()
    return deps.ready()
  }
  const attempt = async (remaining: number): Promise<boolean> => {
    const looked = await lookUntilReady(deps.now() + RING_LIMIT_MS)
    if (side === 'center') { await sweep() }
    if (!looked) { return false }
    if (await settled()) { return true }
    return remaining > ONE && attempt(remaining - ONE)
  }
  return attempt(RING_ATTEMPTS)
}

export const measureMovement = async (
  teleport: (direction: Direction, distance: number) => Promise<void>,
  waitUntilReady: () => Promise<void>,
  now: () => number,
): Promise<Record<Direction, number>> => {
  const result = {} as Record<Direction, number>
  const move = async (index: number): Promise<void> => {
    const direction = DIRECTIONS[index]
    if (!direction) { return }
    const start = now()
    await teleport(direction, TELEPORT_DISTANCE)
    await waitUntilReady()
    result[direction] = (now() - start) / MILLISECONDS
    await move(index + ONE)
  }
  await move(ZERO)
  return result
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
