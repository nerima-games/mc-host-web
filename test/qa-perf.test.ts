import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { Effect, Layer, Option, Schema } from 'effect'
import { BlockId, ChunkAxis, QaNamespaceNameSchema, QaOperationNameSchema, WorldId, blockIdOf, chunkCoord, chunkCoordOfBlock, type BlockPosition } from '@nerima-games/mc-kernel'
import { blockIndex } from '@nerima-games/mc-worldgen'
import { makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeInMemoryWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { buildChunkGeometry, chunkKeyOf, makeProductionWorldRenderer, mirroredCameraState, RenderedChunkCountSchema, type ChunkMeshStatistics, type FrameStatistics, type MeshQuad } from '@nerima-games/mc-render'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { makePerfDebugNamespace, makePerfNamespace } from '../apps/web/qa-perf'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'
import type { DimensionChunk } from '../apps/web/session-persistence'
import { makeWorld } from './fixtures/build'

type DebugDeps = Parameters<typeof makePerfDebugNamespace>[0]
type ChunkDeps = Pick<DebugDeps, 'saveCoordinator' | 'dimensionContext'>
const noChunks: ChunkDeps = { saveCoordinator: { capture: async () => ({ state: undefined, chunks: [] }), retainChunk: () => {} }, dimensionContext: () => undefined }

const GPU = { timerAvailable: true, gpuMs: 2.5, renderer: 'test', software: false }

const REFRACTION = { captured: true, screenRatio: 0.4, visibleMeshCount: 2 }
const GRAPHICS = {
  graphicsQuality: { preset: () => 'high' as const, adaptive: () => ({ enabled: true, step: 1, lastChangeAtMs: 1_500, reason: 'downgrade' as const }) },
  observePostProcessing: () => ({ effects: [{ pass: 'smaa' as const, effects: [] }], refraction: REFRACTION }),
}

const chunkCount = Schema.decodeUnknownSync(RenderedChunkCountSchema)
const MESH = { lod: 1, remesh: { kind: 'full' }, quads: { opaque: 3, water: 2 } } as unknown as ChunkMeshStatistics

const fixture = async (memory: { usedJSHeapSize: number } | undefined, debug: boolean, chunkDeps: ChunkDeps = noChunks, frames: FrameStatistics | undefined = undefined, frameSource: Effect.Effect<FrameStatistics | undefined> = Effect.sync(() => frames)) => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('perf-qa-test'), owners: gameplayOwnerRegistrations() }))
  const base = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  const world = await Effect.runPromise(makeOwnerBackedWorld({ coordinator, world: base, ownerIds: { player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID } }))
  const source = {
    frameStatistics: frameSource,
    pose: world.player.pose,
    distance: () => 1,
    attachment: () => ({ observeChunk: (chunk: { cx: number; cz: number }) => Effect.succeed({ state: chunk.cx === 0 ? 'meshed' as const : 'uploaded' as const, visible: true }), chunkStatistics: (chunk: { cx: number; cz: number }) => Effect.succeed(chunk.cx === 0 ? undefined : MESH) }),
  }
  const namespaces = [...makePerfNamespace(memory === undefined ? {} : { memory }, source, () => GPU, GRAPHICS), ...(debug ? makePerfDebugNamespace({ world, atFrameBoundaryEffect: (work) => work, resetSimState: () => {}, markSessionDirty: () => {}, ...chunkDeps }) : [])]
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]!
  const dispatch = (namespace: string, operation: string, input: unknown) => transport.dispatch(Schema.decodeUnknownSync(QaNamespaceNameSchema)(namespace), Schema.decodeUnknownSync(QaOperationNameSchema)(operation), input)
  return { world, transport, dispatch }
}

describe('performance QA', () => {
  it('reports heap samples and excludes observations from the command count', async () => {
    const memory = { usedJSHeapSize: 100 }
    const f = await fixture(memory, true)
    memory.usedJSHeapSize = 150
    expect(await f.dispatch('perf', 'memory', null)).toMatchObject({ _tag: 'Success', value: { available: true, startBytes: null, nowBytes: 150, ratio: null } })
    expect(f.transport.stateChangingQaCommands).toBe(0)
    const unsupported = await fixture(undefined, false)
    expect(await unsupported.dispatch('perf', 'memory', null)).toMatchObject({ _tag: 'Success', value: { available: false, startBytes: null, nowBytes: null, ratio: null } })
  })
  it('reports the upload state of every column around the player without counting a command', async () => {
    const f = await fixture(undefined, false)
    const { feetPosition } = await Effect.runPromise(f.world.player.pose)
    const center = { cx: Math.floor(feetPosition.x / 16), cz: Math.floor(feetPosition.z / 16) }
    const result = await f.dispatch('perf', 'columns', null) as { value: { center: unknown; distance: number; columns: Record<string, string> } }
    expect(result.value).toMatchObject({ center, distance: 1 })
    expect(Object.keys(result.value.columns)).toHaveLength(9)
    for (const [key, state] of Object.entries(result.value.columns)) expect(state, key).toBe(key.startsWith('0,') ? 'meshed' : 'uploaded')
    expect(f.transport.stateChangingQaCommands).toBe(0)
  })
  it('reports the GPU time', async () => {
    const f = await fixture(undefined, false)
    expect(await f.dispatch('perf', 'gpu', null)).toMatchObject({ _tag: 'Success', value: GPU })
  })
  it('reports what the last frame drew and why the preset changed', async () => {
    const f = await fixture(undefined, false)
    expect(await f.dispatch('perf', 'graphics', null)).toMatchObject({ _tag: 'Success', value: { preset: 'high', effects: [{ pass: 'smaa' }], refraction: REFRACTION } })
    expect(await f.dispatch('perf', 'adaptive', null)).toMatchObject({ _tag: 'Success', value: { enabled: true, step: 1, lastChangeAtMs: 1_500, reason: 'downgrade' } })
    expect(f.transport.stateChangingQaCommands).toBe(0)
  })
  it.each([
    ['before the first frame', undefined, null],
    ['with nothing to draw', [0, 0], { meshed: 0, visible: 0, culled: 0, cullRatio: null }],
    ['with some chunks out of view', [8, 6], { meshed: 8, visible: 6, culled: 2, cullRatio: 0.25 }],
  ] as const)('reports the culled share %s', async (_name, counts, expected) => {
    const f = await fixture(undefined, false, noChunks, counts === undefined ? undefined : { totalChunks: chunkCount(counts[0]), visibleChunks: chunkCount(counts[1]) })
    expect(await f.dispatch('perf', 'chunks', null)).toMatchObject({ _tag: 'Success', value: expected })
    expect(f.transport.stateChangingQaCommands).toBe(0)
  })
  it('reports culling for geometry placed in front of and outside the view', async () => {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      class GpuSurface {
        render = vi.fn<() => void>()
        setSize = vi.fn<() => void>()
        setClearColor = vi.fn<() => void>()
        dispose = vi.fn<() => void>()
      }
      const renderer = yield* makeProductionWorldRenderer<
        object, THREE.BufferGeometry<THREE.NormalBufferAttributes>, THREE.MeshBasicMaterial,
        THREE.InstancedBufferGeometry, THREE.ShaderMaterial
      >({ ...THREE, WebGLRenderer: GpuSurface }, {}, { width: 100, height: 100 }, new THREE.Texture())
      yield* Effect.addFinalizer(() => renderer.dispose)
      const quad: MeshQuad = { blockId: BlockId(1), direction: 'yPos', role: 'top', lx: 0, y: 0, lz: 0, width: 4, height: 3, ao: 0 }
      for (const [index, lx, lz] of [[0, 0, -10], [1, 0, 10], [2, 20, -10]] as const) {
        yield* renderer.setChunk(chunkKeyOf(chunkCoord(ChunkAxis(index), ChunkAxis(0))), buildChunkGeometry([{ ...quad, lx, lz }]))
      }
      const f = yield* Effect.promise(() => fixture(undefined, false, noChunks, undefined, renderer.frameStatistics))
      expect(yield* Effect.promise(() => f.dispatch('perf', 'chunks', null))).toMatchObject({ _tag: 'Success', value: null })
      yield* renderer.draw(mirroredCameraState(undefined))
      expect(yield* Effect.promise(() => f.dispatch('perf', 'chunks', null))).toMatchObject({
        _tag: 'Success', value: { meshed: 3, visible: 1, culled: 2, cullRatio: 2 / 3 },
      })
      expect(f.transport.stateChangingQaCommands).toBe(0)
    })))
  })
  it('reports the mesh statistics of the columns that have geometry', async () => {
    const f = await fixture(undefined, false)
    const result = await f.dispatch('perf', 'meshes', null) as { value: { meshes: Record<string, unknown> } }
    expect(Object.keys(result.value.meshes).every((key) => !key.startsWith('0,'))).toBe(true)
    expect(Object.keys(result.value.meshes)).toHaveLength(6)
    expect(Object.values(result.value.meshes)[0]).toEqual(MESH)
  })
  it('moves relative to the current pose and counts every command', async () => {
    const f = await fixture(undefined, true)
    for (const [dx, dz] of [[200, 0], [0, -200], [-200, 200]] as const) {
      const before = await Effect.runPromise(f.world.player.pose)
      const result = await f.dispatch('perf.debug', 'teleport', { dx, dz })
      expect(result).toMatchObject({ _tag: 'Success', value: { ...before, feetPosition: { ...before.feetPosition, x: before.feetPosition.x + dx, z: before.feetPosition.z + dz } } })
      expect(await Effect.runPromise(f.world.player.pose)).toEqual((result as { value: unknown }).value)
    }
    expect(f.transport.stateChangingQaCommands).toBe(3)
    const disabled = await fixture(undefined, false)
    expect(await disabled.dispatch('perf.debug', 'teleport', { dx: 1, dz: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(disabled.transport.stateChangingQaCommands).toBe(1)
  })
  it('marks resident chunks through their store and retains the changed copy of the others', async () => {
    const source = makeWorld(0, 0)
    source.set(0, 0, 0, 0)
    source.set(16, 0, 0, 0)
    const [resident, away] = source.chunks().map(({ chunk }) => chunk)
    const glass = Option.getOrThrow(blockIdOf('glass'))
    const index = blockIndex(0, 200, 0)
    const known = new Map<number, DimensionChunk>([resident!, away!].map((chunk) => [chunk.coord.cx, { dimension: 'overworld', chunk }]))
    const written: BlockPosition[] = []
    const retained: DimensionChunk[] = []
    const context = {
      worldgenChunkStore: { isLoaded: (coord: { cx: number }) => Effect.succeed(coord.cx === 0) },
      chunkStore: {
        setBlock: (position: BlockPosition, block: number) => Effect.sync(() => {
          written.push(position)
          known.get(chunkCoordOfBlock(position).cx)!.chunk.blocks[index] = block
        }),
      },
    } as unknown as NonNullable<ReturnType<DebugDeps['dimensionContext']>>
    const f = await fixture(undefined, true, {
      saveCoordinator: {
        capture: async () => ({ state: undefined, chunks: [...known.values()] }),
        retainChunk: (chunk) => {
          retained.push(chunk)
          known.set(chunk.chunk.coord.cx, chunk)
        },
      },
      dimensionContext: () => context,
    })
    const input = { y: 200, block: glass }
    expect(await f.dispatch('perf.debug', 'marked', input)).toMatchObject({ _tag: 'Success', value: 0 })
    // The dispatcher counts every perf.debug operation, so the measurement reads it after the pause.
    expect(f.transport.stateChangingQaCommands).toBe(1)
    expect(await f.dispatch('perf.debug', 'mark', input)).toMatchObject({ _tag: 'Success' })
    expect(written).toMatchObject([{ x: 0, y: 200, z: 0 }])
    expect(retained.map(({ chunk }) => [chunk.coord.cx, chunk.blocks[index]])).toEqual([[1, glass]])
    expect(away!.blocks[index]).not.toBe(glass)
    expect(await f.dispatch('perf.debug', 'marked', input)).toMatchObject({ _tag: 'Success', value: 2 })
  })
})
