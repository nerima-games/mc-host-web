import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, ChunkAxis, chunkCoord, CHUNK_SIZE_XZ } from '@nerima-games/mc-kernel'
import { attachChunkStoreRenderer, makeProductionWorldRenderer } from '@nerima-games/mc-render'
import { blockIndex, CHUNK_VOLUME, ChunkCapacity, makeChunkStore, type ChunkSource } from '@nerima-games/mc-worldgen'
import { Effect, Option } from 'effect'
import * as THREE from 'three'
import { vi } from 'vitest'

describe('host chunk meshing with the pinned packages', () => {
  it.effect.each(['stone', 'spruce_log', 'jungle_log', 'acacia_log'] as const)('meshes a chunk containing %s', (block) =>
    Effect.gen(function* () {
      class GpuSurface {
        render = vi.fn<() => void>()
        setSize = vi.fn<() => void>()
        setClearColor = vi.fn<() => void>()
        dispose = vi.fn<() => void>()
      }
      const source: ChunkSource = (coord) => {
        const blocks = new Uint16Array(CHUNK_VOLUME)
        blocks[blockIndex(1, 64, 1)] = Option.getOrThrow(blockIdOf(block))
        return Effect.succeed({ coord, blocks, biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS') })
      }
      const renderer = yield* makeProductionWorldRenderer<
        object, THREE.BufferGeometry<THREE.NormalBufferAttributes>, THREE.MeshBasicMaterial,
        THREE.InstancedBufferGeometry, THREE.ShaderMaterial
      >({ ...THREE, WebGLRenderer: GpuSurface }, {}, { width: 64, height: 64 }, new THREE.Texture())
      yield* Effect.gen(function* () {
        const store = yield* makeChunkStore(source, ChunkCapacity(4))
        const attachment = yield* attachChunkStoreRenderer(renderer, store)
        const coord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
        yield* store.load(coord)
        const report = yield* attachment.update
        expect(report.meshed).toBe(1)
        expect(yield* attachment.drainFaults).toEqual([])
        expect((yield* attachment.chunkStatistics(coord))?.quads.opaque).toBeGreaterThan(0)
        yield* attachment.detach
      }).pipe(Effect.ensuring(renderer.dispose))
    }),
  )
})
