import { describe, expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import * as THREE from 'three'
import { vi } from 'vitest'

import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { makeProductionWorldRenderer } from '@nerima-games/mc-render'
import {
  BIOMES, blockIndex, CHUNK_SIZE_XZ, CHUNK_VOLUME, ChunkCapacity, generatedChunkSource, makeChunkStore, NoiseSeed, type ChunkSource,
} from '@nerima-games/mc-worldgen'

import { createHostLevelOfDetail } from '../apps/web/entrypoints/host-dimension'
import { makeDimensionChunkContext } from '../apps/web/entrypoints/host-render'

class GpuSurface {
  render = vi.fn<() => void>()
  setSize = vi.fn<() => void>()
  setClearColor = vi.fn<() => void>()
  dispose = vi.fn<() => void>()
}

const column = (cx: number, cz: number) => chunkCoord(ChunkAxis(cx), ChunkAxis(cz))
const row = (cx: number) => column(cx, 0)

const stone = Option.getOrThrow(blockIdOf('stone'))
const water = Option.getOrThrow(blockIdOf('water'))

/** Ground with steps of up to 3 blocks between columns, under water up to `waterLevel` and an open sky. */
const steppedGround = (waterLevel = 0): ChunkSource => (coord) => Effect.sync(() => {
  const blocks = new Uint16Array(CHUNK_VOLUME).fill(Option.getOrThrow(blockIdOf('air')))
  for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) {
    for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
      const height = 10 + ((lx * 7 + lz * 5 + ((lx * lz) % 3)) % 4)
      for (let y = 0; y <= Math.max(height, waterLevel); y += 1) blocks[blockIndex(lx, y, lz)] = y <= height ? stone : water
    }
  }
  return { coord, blocks, biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => BIOMES[0]) }
})

/** The sky light byte of every vertex of the chunk meshes that faces up. */
const skyLightOfTopFaces = (scene: THREE.Scene): ReadonlyArray<number> => {
  const light: Array<number> = []
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    const geometry: THREE.BufferGeometry = object.geometry
    const normal = geometry.getAttribute('normal')
    const color = geometry.getAttribute('color')
    if (normal === undefined || color === undefined) return
    for (let vertex = 0; vertex < normal.count; vertex += 1) {
      if (normal.getY(vertex) === 1) light.push(Math.round(color.getY(vertex) * 255))
    }
  })
  return light
}

const contextWith = (
  renderDistance: number | undefined,
  columns: ReadonlyArray<number>,
  source: ChunkSource = generatedChunkSource(NoiseSeed(1)),
) => Effect.gen(function* () {
  const scenes: Array<THREE.Scene> = []
  class RecordedScene extends THREE.Scene {
    constructor() {
      super()
      scenes.push(this)
    }
  }
  const renderer = yield* makeProductionWorldRenderer<
    object, THREE.BufferGeometry<THREE.NormalBufferAttributes>, THREE.MeshBasicMaterial,
    THREE.InstancedBufferGeometry, THREE.ShaderMaterial
  >({ ...THREE, Scene: RecordedScene, WebGLRenderer: GpuSurface }, {}, { width: 64, height: 64 }, new THREE.Texture())
  yield* Effect.addFinalizer(() => renderer.dispose)
  const store = yield* makeChunkStore(source, ChunkCapacity(32))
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
  return { camera, context, levels, scenes, settle, store }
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

      yield* store.setBlock(blockPosition(BlockAxis(4 * 16 + 8), BlockAxis(200), BlockAxis(8)), stone)
      yield* settle
      expect((yield* context.renderAttachment.chunkStatistics(row(4)))?.remesh).toEqual({
        kind: 'partial', region: { min: [7, 199, 7], max: [10, 202, 10] },
      })
      expect((yield* context.renderAttachment.chunkStatistics(row(0)))?.remesh).toEqual({ kind: 'full' })
    }).pipe(Effect.scoped))

  it.effect('keeps the sky light on open ground at every tier', () =>
    Effect.gen(function* () {
      for (const [cx, level] of [[0, 0], [4, 1], [8, 2]] as const) {
        const { levels, scenes } = yield* contextWith(undefined, [cx], steppedGround())
        expect(yield* levels).toEqual([level])

        const light = scenes.flatMap(skyLightOfTopFaces)
        expect(light.length, `top faces at level ${level}`).toBeGreaterThan(0)
        expect(new Set(light), `sky light at level ${level}`).toEqual(new Set([255]))
      }
    }).pipe(Effect.scoped))

  it.effect('keeps the water of the coarsest tier at full detail', () =>
    Effect.gen(function* () {
      const { camera, context, levels, settle, store } = yield* contextWith(undefined, [8], steppedGround(12))
      for (const [cx, cz] of [[7, 0], [9, 0], [8, 1], [8, -1]] as const) yield* store.load(column(cx, cz))
      yield* settle
      expect(yield* levels).toEqual([2])
      const coarsest = yield* context.renderAttachment.chunkStatistics(row(8))

      camera.x = 8 * 16 + 8
      yield* settle
      expect(yield* levels).toEqual([0])
      const finest = yield* context.renderAttachment.chunkStatistics(row(8))

      expect(finest?.quads.water).toBeGreaterThan(0)
      expect(coarsest?.quads.water).toBe(finest?.quads.water)
      expect(coarsest?.quads.opaque, 'the ground of the same chunk is simplified').toBeLessThan(finest?.quads.opaque ?? 0)
    }).pipe(Effect.scoped))
})
