import { blockIdOf, blockPosition, BlockAxis } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { describe, expect, it } from 'vitest'
import { countHostBookshelves } from '../apps/web/enchanting-bookshelves'

const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
const air = Option.getOrThrow(blockIdOf('air'))
const table = Option.getOrThrow(blockIdOf('enchanting_table'))
const shelf = Option.getOrThrow(blockIdOf('bookshelf'))
const stone = Option.getOrThrow(blockIdOf('stone'))
const key = (x: number, y: number, z: number) => `${x},${y},${z}`
const ring = Array.from({ length: 25 }, (_, n) => ({ x: Math.floor(n / 5) - 2, z: n % 5 - 2 }))
  .filter(({ x, z }) => Math.max(Math.abs(x), Math.abs(z)) === 2)

describe('enchanting table shelves', () => {
  it.each([0, 8, 15, 16])('counts %i shelves with a maximum of 15', (count) => {
    const cells = new Map(ring.slice(0, count).map(({ x, z }) => [key(x, 64, z), shelf]))
    cells.set(key(0, 64, 0), table)
    expect(countHostBookshelves(at, (pos) => cells.get(key(pos.x, pos.y, pos.z)) ?? air)).toBe(Math.min(count, 15))
  })
  it('excludes an obstructed shelf and refuses an unreadable cell or missing table', () => {
    const cells = new Map([[key(0, 64, 0), table], [key(2, 64, 1), shelf], [key(1, 64, 0), stone]])
    const read = (pos: typeof at) => cells.get(key(pos.x, pos.y, pos.z)) ?? air
    expect(countHostBookshelves(at, read)).toBe(0)
    expect(countHostBookshelves(at, (pos) => pos.x === 2 ? undefined : read(pos))).toBeUndefined()
    cells.set(key(0, 64, 0), air)
    expect(countHostBookshelves(at, read)).toBeUndefined()
  })
  it('counts upper and lower shelves independently across a chunk boundary', () => {
    const edge = blockPosition(BlockAxis(15), BlockAxis(64), BlockAxis(15))
    const cells = new Map([
      [key(15, 64, 15), table], [key(17, 64, 16), shelf], [key(17, 65, 16), shelf],
      [key(16, 65, 15), stone], [key(18, 64, 15), shelf],
    ])
    expect(countHostBookshelves(edge, (pos) => cells.get(key(pos.x, pos.y, pos.z)) ?? air)).toBe(1)
  })
})
