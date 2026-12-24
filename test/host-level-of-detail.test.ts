import { describe, expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import * as THREE from 'three'
import { vi } from 'vitest'

import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { makeProductionWorldRenderer } from '@nerima-games/mc-render'
import { ChunkCapacity, generatedChunkSource, makeChunkStore, NoiseSeed } from '@nerima-games/mc-worldgen'

import { createHostLevelOfDetail } from '../apps/web/entrypoints/host-dimension'
import { makeDimensionChunkContext } from '../apps/web/entrypoints/host-render'

class GpuSurface {
  render = vi.fn<() => void>()
  setSize = vi.fn<() => void>()
  setClearColor = vi.fn<() => void>()
  dispose = vi.fn<() => void>()
}

const row = (cx: number) => chunkCoord(ChunkAxis(cx), ChunkAxis(0))

const contextWith = (renderDistance: number | undefined, columns: ReadonlyArray<number>) => Effect.gen(function* () {
  const renderer = yield* makeProductionWorldRenderer<
    object, THREE.BufferGeometry<THREE.NormalBufferAttributes>, THREE.MeshBasicMaterial,
    THREE.InstancedBufferGeometry, THREE.ShaderMaterial
  >({ ...THREE, WebGLRenderer: GpuSurface }, {}, { width: 64, height: 64 }, new THREE.Texture())
  yield* Effect.addFinalizer(() => renderer.dispose)
  const store = yield* makeChunkStore(generatedChunkSource(NoiseSeed(1)), ChunkCapacity(32))
  const camera = { x: 8 }
  const context = yield* makeDimensionChunkContext(
    renderer, 'overworld', { chunkStore: store, worldgenChunkStore: store }, false,
    createHostLevelOfDetail(() => renderDistance, Effect.sync(() => ({ feetPosition: { x: camera.x, y: 80, z: 8 } as never }))),
  )
  for (const cx of columns) yield* store.load(row(cx))
  const settle = Effect.forEach([0, 1, 2, 3], () => context.renderAttachment.update, { discard: true })
  yield* settle
  const levels = Effect.map(
    Effect.forEach(columns, (cx) => context.renderAttachment.chunkStatistics(row(cx))),
    (statistics) => statistics.map((entry) => entry?.lod),
  )
  return { camera, context, levels, settle, store }
})

describe('level of detail of the host chunks', () => {
  it.effect('keeps the first tier at 4 chunks when the render distance is automatic or short', () =>
    Effect.gen(function* () {
      for (const distance of [undefined, 2]) {
        const { levels } = yield* contextWith(distance, [0, 3, 4, 8])
        expect(yield* levels, String(distance)).toEqual([0, 0, 1, 2])
      }
    }).pipe(Effect.scoped))

  it.effect('moves the tiers out with a long render distance', () =>
    Effect.gen(function* () {
      const { levels } = yield* contextWith(16, [0, 7, 8, 16])
      expect(yield* levels).toEqual([0, 0, 1, 2])
    }).pipe(Effect.scoped))

  it.effect('follows the player, and re-meshes only around a changed block', () =>
    Effect.gen(function* () {
      const { camera, context, levels, settle, store } = yield* contextWith(undefined, [0, 4, 8])
      camera.x = 4 * 16 + 8
      yield* settle
      expect(yield* levels).toEqual([1, 0, 1])

      const stone = Option.getOrThrow(blockIdOf('stone'))
      yield* store.setBlock(blockPosition(BlockAxis(4 * 16 + 8), BlockAxis(200), BlockAxis(8)), stone)
      yield* settle
      expect((yield* context.renderAttachment.chunkStatistics(row(4)))?.remesh).toEqual({
        kind: 'partial', region: { min: [7, 199, 7], max: [10, 202, 10] },
      })
      expect((yield* context.renderAttachment.chunkStatistics(row(0)))?.remesh).toEqual({ kind: 'full' })
    }).pipe(Effect.scoped))
})
