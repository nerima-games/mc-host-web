import { afterEach, describe, expect, it, vi } from 'vitest'
import { ATLAS_PIXELS } from '@nerima-games/mc-render'
import { Result } from 'effect'

import { loadTerrainAtlas, terrainAtlasTexture } from '../apps/web/terrain-atlas'

afterEach(() => { vi.unstubAllGlobals() })

describe('terrain atlas', () => {
  it('uploads the image top row at v = 1, where the chunk shader reads tile row 0', () => {
    const data = new Uint8Array(ATLAS_PIXELS * ATLAS_PIXELS * 4)
    const texture = Result.getOrThrow(terrainAtlasTexture({ data, width: ATLAS_PIXELS, height: ATLAS_PIXELS }))

    expect(texture.flipY).toBe(true)
    expect(texture.image.data).toBe(data)
    expect(texture.mipmaps).toHaveLength(6)
  })

  it('rejects an image of another size', () => {
    const result = terrainAtlasTexture({ data: new Uint8Array(16 * 16 * 4), width: 16, height: 16 })

    expect(Result.isFailure(result) && result.failure.reason).toBe('unexpected-size')
  })

  it.each([
    ['the request fails', () => Promise.reject(new TypeError('offline'))],
    ['the server has no atlas', () => Promise.resolve(new Response(null, { status: 404 }))],
  ])('reports an unreadable atlas when %s', async (_case, fetchAtlas) => {
    vi.stubGlobal('fetch', fetchAtlas)

    const result = await loadTerrainAtlas('http://127.0.0.1/atlas.png')

    expect(Result.isFailure(result) && result.failure.reason).toBe('unreadable')
  })
})
