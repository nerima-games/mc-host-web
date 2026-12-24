import { expect, it } from 'vitest'
import { lookUntilReady, measureHeap, measureMovement, offsetOf, prepareRing } from '../perf/scenarios'

it('moves 200 blocks around a square and ends where it started', async () => {
  let clock = 0
  const moves: Array<string> = []
  const position = { x: 0, z: 0 }
  const result = await measureMovement(async (direction, distance) => {
    moves.push(`${direction}:${distance}`)
    const { dx, dz } = offsetOf(direction, distance)
    position.x += dx
    position.z += dz
    return clock
  }, async () => { clock += 1_500; return clock })
  expect(moves).toEqual(['north:200', 'east:200', 'south:200', 'west:200'])
  expect(position).toEqual({ x: 0, z: 0 })
  expect(result).toEqual({ north: 1.5, south: 1.5, east: 1.5, west: 1.5 })
})

it('records a wait past the limit as thirty seconds', async () => {
  const waits = [undefined, 30_001, 30_000, 5_010]
  const deadlines: Array<number> = []
  const result = await measureMovement(async () => 0, async (deadline) => { deadlines.push(deadline); return waits.shift() })
  expect(deadlines).toEqual([30_000, 30_000, 30_000, 30_000])
  expect(result).toEqual({ north: 30, east: 30, south: 30, west: 5.01 })
})

const looking = async (readyAfter: number, deadline: number) => {
  let clock = 0
  let turns = 0
  let finished = 0
  const readyAt = await lookUntilReady({
    now: () => clock,
    pause: async () => { clock += 100 },
    ready: async () => clock >= readyAfter,
    turn: async () => {
      turns += 1
      await new Promise(resolve => { setImmediate(resolve) })
      finished += 1
    },
  }, deadline)
  return { readyAt, turns, finished }
}

it('reads the clock when the poll succeeds and lets the last turn finish', async () => {
  const ready = await looking(300, 30_000)
  expect(ready.readyAt).toBe(300)
  expect(ready.finished).toBe(ready.turns)
  const late = await looking(Number.POSITIVE_INFINITY, 500)
  expect(late.readyAt).toBeUndefined()
  expect(late.finished).toBe(late.turns)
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

const ring = async (readyAt: (sweeps: number, settles: number) => boolean) => {
  let clock = 0
  let settles = 0
  const sweeps: Array<string> = []
  const ready = await prepareRing({
    now: () => clock,
    ready: async () => readyAt(sweeps.length, settles),
    settle: async () => { settles += 1 },
    sweep: async (from) => { sweeps.push(from); clock += 1_000 },
  })
  return { ready, settles, sweeps }
}

it('looks around until the ring is ready and settles one turn from the center', async () => {
  expect(await ring((sweeps) => sweeps >= 2)).toEqual({ ready: true, settles: 1, sweeps: ['center', 'turned', 'center'] })
  expect(await ring(() => true)).toEqual({ ready: true, settles: 1, sweeps: ['center'] })
})

it('gives up after a minute of looking and leaves the view turned', async () => {
  const result = await ring(() => false)
  expect(result).toMatchObject({ ready: false, settles: 0 })
  expect(result.sweeps).toHaveLength(61)
  expect(result.sweeps.at(-1)).toBe('center')
})

it('looks again when settling loses a column, three times at most', async () => {
  expect(await ring((sweeps, settles) => settles === 0 || sweeps > 1)).toMatchObject({ ready: true })
  let checks = 0
  const flapping = await ring(() => { checks += 1; return checks % 2 === 1 })
  expect(flapping).toEqual({ ready: false, settles: 3, sweeps: ['center'] })
})

it('rejects with the failure of a turn that breaks while the poll is still waiting', async () => {
  let clock = 0
  await expect(lookUntilReady({
    now: () => clock,
    pause: async () => { clock += 100; await new Promise(resolve => { setImmediate(resolve) }) },
    ready: async () => false,
    turn: async () => { throw new Error('mouse lost') },
  }, 500)).rejects.toThrow('mouse lost')
})
