import { describe, expect, it } from 'vitest'
import { Result } from 'effect'
import { generateTerrainAtlas } from '@nerima-games/mc-render'
import { atlasMipLevels } from '../apps/web/atlas-mipmaps'

const CELL = 48
const TILE_START = 16
const TILE_END = 32

describe('terrain atlas mipmaps', () => {
  it('never averages a neighbouring tile into a texel that a tile samples', () => {
    const atlas = generateTerrainAtlas()
    if (Result.isFailure(atlas)) throw new Error('atlas generation failed')
    const { width, height } = atlas.success
    const columns = width / CELL
    // Each cell holds its own number, so any mixing changes the value.
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const cell = Math.floor(y / CELL) * columns + Math.floor(x / CELL)
        data.set([cell % 256, Math.floor(cell / 256), 0, 255], (y * width + x) * 4)
      }
    }

    const levels = atlasMipLevels({ data, width, height })

    expect(levels.map((level) => level.width)).toEqual([1536, 768, 384, 192, 96, 48])
    const mixed: Array<string> = []
    levels.forEach((level, index) => {
      const scale = 2 ** index
      for (let cellY = 0; cellY < height / CELL; cellY += 1) {
        for (let cellX = 0; cellX < columns; cellX += 1) {
          const cell = cellY * columns + cellX
          for (let y = TILE_START; y < TILE_END; y += 1) {
            for (let x = TILE_START; x < TILE_END; x += 1) {
              const offset = (Math.floor((cellY * CELL + y) / scale) * level.width + Math.floor((cellX * CELL + x) / scale)) * 4
              if (level.data[offset] !== cell % 256 || level.data[offset + 1] !== Math.floor(cell / 256)) {
                mixed.push(`level ${String(index)} cell ${String(cell)}`)
              }
            }
          }
        }
      }
    })
    expect(mixed.slice(0, 3)).toEqual([])
  })

  it('keeps the color of a tile edge when it shrinks into transparent texels', () => {
    const data = new Uint8Array(64 * 64 * 4)
    data.set([90, 160, 40, 255], 0)

    const [, half] = atlasMipLevels({ data, width: 64, height: 64 })

    expect([...half!.data.subarray(0, 4)]).toEqual([90, 160, 40, 64])
    expect([...half!.data.subarray(4, 8)]).toEqual([0, 0, 0, 0])
  })
})
