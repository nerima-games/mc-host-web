import { heapRatio } from './contract'
import { type Direction } from './readiness'

export const measureMovement = async (
  teleport: (direction: Direction, distance: number) => Promise<void>,
  waitUntilReady: () => Promise<void>,
  now: () => number,
): Promise<Record<Direction, number>> => {
  const result = {} as Record<Direction, number>
  for (const direction of ['north', 'south', 'east', 'west'] as const) {
    const start = now()
    await teleport(direction, 200)
    await waitUntilReady()
    result[direction] = (now() - start) / 1_000
  }
  return result
}

export const measureHeap = async (
  waitUntil: (elapsedMs: number) => Promise<void>,
  sampleHeap: () => Promise<number>,
  drive: () => Promise<void>,
): Promise<{ before: Array<number>; after: Array<number>; ratio: number | undefined }> => {
  const before: Array<number> = []
  const after: Array<number> = []
  for (let second = 0; second < 7_200; second += 1) {
    await waitUntil(second * 1_000)
    await drive()
    if (second >= 120 && second < 180) before.push(await sampleHeap())
    if (second >= 7_140) after.push(await sampleHeap())
  }
  await waitUntil(7_200_000)
  return { before, after, ratio: heapRatio(before, after) }
}
