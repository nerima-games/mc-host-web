import { expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import * as THREE from 'three'
import { vi } from 'vitest'

import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { makeProductionWorldRenderer } from '@nerima-games/mc-render'
import { ChunkCapacity, generatedChunkSource, makeChunkStore, NoiseSeed } from '@nerima-games/mc-worldgen'

import { makeDimensionChunkContext } from '../apps/web/entrypoints/host-render'

class GpuSurface {
  render = vi.fn<() => void>()
  setSize = vi.fn<() => void>()
  setClearColor = vi.fn<() => void>()
  dispose = vi.fn<() => void>()
}

const row = (cx: number) => chunkCoord(ChunkAxis(cx), ChunkAxis(0))

it.effect('re-meshes only around a changed block, and leaves the other chunks alone', () =>
  Effect.gen(function* () {
    const renderer = yield* makeProductionWorldRenderer<
      object, THREE.BufferGeometry<THREE.NormalBufferAttributes>, THREE.MeshBasicMaterial,
      THREE.InstancedBufferGeometry, THREE.ShaderMaterial
    >({ ...THREE, WebGLRenderer: GpuSurface }, {}, { width: 64, height: 64 }, new THREE.Texture())
    yield* Effect.addFinalizer(() => renderer.dispose)
    const store = yield* makeChunkStore(generatedChunkSource(NoiseSeed(1)), ChunkCapacity(32))
    const context = yield* makeDimensionChunkContext(
      renderer, 'overworld', { chunkStore: store, worldgenChunkStore: store }, false,
    )
    const settle = Effect.forEach([0, 1, 2, 3], () => context.renderAttachment.update, { discard: true })
    const remeshOf = (cx: number) => Effect.map(context.renderAttachment.chunkStatistics(row(cx)), (statistics) => statistics?.remesh)
    for (const cx of [0, 4]) yield* store.load(row(cx))
    yield* settle

    const stone = Option.getOrThrow(blockIdOf('stone'))
    yield* store.setBlock(blockPosition(BlockAxis(4 * 16 + 8), BlockAxis(200), BlockAxis(8)), stone)
    yield* settle

    expect(yield* remeshOf(4)).toEqual({ kind: 'partial', region: { min: [7, 199, 7], max: [10, 202, 10] } })
    expect(yield* remeshOf(0)).toEqual({ kind: 'full' })
  }).pipe(Effect.scoped))
