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
