import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'

import { biomeOfColumn } from '../apps/web/entrypoints/host-render'

type Store = Parameters<typeof biomeOfColumn>[0]

/** Every column of the one loaded chunk is `inside`, except the `special` one. */
const storeWith = (loaded: { readonly cx: number; readonly cz: number }, special: { readonly index: number; readonly biome: string }, inside = 'plains'): Store => ({
  peek: (coord: { readonly cx: number; readonly cz: number }) => Effect.succeed(
    coord.cx === loaded.cx && coord.cz === loaded.cz
      ? { biomes: Array.from({ length: 256 }, (_, index) => index === special.index ? special.biome : inside) }
      : undefined),
}) as unknown as Store

const biomeAt = (store: Store, x: number, z: number) => Effect.runSync(biomeOfColumn(store, { x, z }))

describe('biome of the player column', () => {
  it('reads the column the player stands in, on both sides of the origin', () => {
    const indices = Array.from({ length: 256 }, (_, index) => index).filter((index) =>
      biomeAt(storeWith({ cx: -1, cz: 0 }, { index, biome: 'desert' }), -0.5, 3.9) === 'desert')
    expect(indices).toHaveLength(1)
    const store = storeWith({ cx: -1, cz: 0 }, { index: indices[0]!, biome: 'desert' })
    expect(biomeAt(store, -1, 3)).toBe('desert')
    expect(biomeAt(store, -1.1, 3)).toBe('plains')
    expect(biomeAt(store, -0.5, 4)).toBe('plains')
  })

  it.each([['NETHER', 'nether_wastes'], ['END', 'the_end'], ['PLAINS', undefined]])('names %s as %s', (stored, shown) => {
    expect(biomeAt(storeWith({ cx: 0, cz: 0 }, { index: 0, biome: 'plains' }, stored), 5, 5)).toBe(shown)
  })

  it('has no answer while the chunk is not loaded', () => {
    expect(biomeAt(storeWith({ cx: 0, cz: 0 }, { index: 0, biome: 'plains' }), 16, 0)).toBeUndefined()
  })
})
