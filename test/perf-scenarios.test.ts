import { expect, it } from 'vitest'
import { measureHeap, measureMovement } from '../perf/scenarios'

it('measures four 200-block teleports through readiness', async () => {
  let clock = 0
  const moves: Array<string> = []
  const result = await measureMovement(async (direction, distance) => {
    moves.push(`${direction}:${distance}`)
    clock += 1_000
  }, async () => { clock += 500 }, () => clock)
  expect(moves).toEqual(['north:200', 'south:200', 'east:200', 'west:200'])
  expect(result).toEqual({ north: 1.5, south: 1.5, east: 1.5, west: 1.5 })
})

it('samples the two prescribed windows while driving for two hours', async () => {
  let elapsed = 0
  let drives = 0
  const result = await measureHeap(async (time) => { elapsed = time }, async () => elapsed < 180_000 ? 10 : 15, async () => { drives += 1 })
  expect(drives).toBe(7_200)
  expect(result.before).toEqual(Array(60).fill(10))
  expect(result.after).toEqual(Array(60).fill(15))
  expect(result.ratio).toBe(1.5)
})
