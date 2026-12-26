import { ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { makeBudgetedDirtySource } from '@nerima-games/mc-render'
import type { LoadingSessionView } from '@nerima-games/mx-ui'
import { Effect, Result } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type LoadingModel = NonNullable<Parameters<LoadingSessionView['render']>[0]>

const shown = vi.hoisted(() => ({ models: [] as unknown[], start: (): void => {} }))

vi.mock('@nerima-games/mx-ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
  createLoadingSessionView: (_document: unknown, _root: unknown, actions: { readonly start: () => void }) => {
    shown.start = actions.start
    return { render: (model: unknown) => { shown.models.push(model) }, destroy: () => {} }
  },
}))

import { createHostLoading, startHostSessionDisplay } from '../apps/web/entrypoints/host-boot'
import { createFirstView } from '../apps/web/entrypoints/host-first-view'

const TIMEOUT_EXPIRED = 2
const WAIT_FAILED = 3
const CONDITION_SATISFIED = 4

const overworld = () => 'overworld' as const

const gpu = (options: { readonly fence?: WebGLSync | null } = {}) => {
  const state = { status: TIMEOUT_EXPIRED, fences: 0, waits: 0, deleted: 0 }
  const context = {
    SYNC_GPU_COMMANDS_COMPLETE: 0,
    SYNC_FLUSH_COMMANDS_BIT: 1,
    TIMEOUT_EXPIRED,
    fenceSync: () => {
      state.fences += 1
      return options.fence === undefined ? {} : options.fence
    },
    clientWaitSync: () => {
      state.waits += 1
      return state.status
    },
    deleteSync: () => { state.deleted += 1 },
  } as unknown as WebGL2RenderingContext
  return { state, context }
}

describe('first view', () => {
  it('waits for every resident chunk to be meshed, then for the GPU', () => {
    const { state, context } = gpu()
    let frames = 0
    const firstView = createFirstView({ context, dimension: overworld, residentChunks: () => 9, framesDrawn: () => frames, chunksPerFrame: 4 })
    const afterFrame = (): number => {
      frames += 1
      return firstView()
    }
    expect([firstView(), afterFrame(), afterFrame()]).toEqual([0, 1 / 4, 2 / 4])
    expect(state.fences).toBe(0)
    expect([afterFrame(), afterFrame()]).toEqual([3 / 4, 3 / 4])
    expect(state).toMatchObject({ fences: 1, waits: 2, deleted: 0 })
    state.status = CONDITION_SATISFIED
    expect([afterFrame(), afterFrame()]).toEqual([1, 1])
    expect(state).toMatchObject({ fences: 1, waits: 3, deleted: 1 })
  })

  it('does not advance while a paused game draws nothing', () => {
    const { state, context } = gpu()
    state.status = CONDITION_SATISFIED
    const firstView = createFirstView({ context, dimension: overworld, residentChunks: () => 9, framesDrawn: () => 1, chunksPerFrame: 4 })
    expect(Array.from({ length: 10 }, firstView)).toEqual(Array.from({ length: 10 }, () => 1 / 4))
    expect(state.fences).toBe(0)
  })

  it('counts no frame drawn before a change of dimension that came before the first call', () => {
    let dimension: 'nether' | 'overworld' = 'nether'
    const firstView = createFirstView({
      context: null,
      dimension: () => dimension,
      residentChunks: () => 4,
      framesDrawn: () => 1,
      chunksPerFrame: 4,
    })
    dimension = 'overworld'
    expect(firstView()).toBe(0)
  })

  it.each([
    ['before every chunk is meshed', 2, { fences: 0, deleted: 0 }],
    ['while the GPU is still drawing', 3, { fences: 1, deleted: 1 }],
  ])('starts again when the dimension changes %s', (_name, framesBefore, atChange) => {
    const { state, context } = gpu()
    let frames = 0
    let dimension: 'nether' | 'overworld' = 'nether'
    const residents = { nether: 9, overworld: 5 }
    const firstView = createFirstView({
      context,
      dimension: () => dimension,
      residentChunks: () => residents[dimension],
      framesDrawn: () => frames,
      chunksPerFrame: 4,
    })
    const afterFrame = (): number => {
      frames += 1
      return firstView()
    }
    firstView()
    for (let frame = 0; frame < framesBefore; frame += 1) afterFrame()

    dimension = 'overworld'
    state.status = CONDITION_SATISFIED
    expect(firstView()).toBe(0)
    expect(state).toMatchObject(atChange)
    expect(afterFrame()).toBe(1 / 3)
    expect(state).toMatchObject(atChange)
    state.status = TIMEOUT_EXPIRED
    expect(afterFrame()).toBe(2 / 3)
    expect(state.fences).toBe(atChange.fences + 1)
    state.status = CONDITION_SATISFIED
    expect(afterFrame()).toBe(1)
  })

  it('counts enough frames for each waiting chunk, even while one is edited every frame', () => {
    const chunks = Array.from({ length: 9 }, (_, cx) => chunkCoord(ChunkAxis(cx), ChunkAxis(0)))
    const queue = Result.getOrThrow(makeBudgetedDirtySource({ drain: Effect.succeed({ changed: [], removed: [] }) }, 4))
    queue.enqueue({ changed: chunks, removed: [] })
    let frames = 0
    const firstView = createFirstView({ context: null, dimension: overworld, residentChunks: () => chunks.length, framesDrawn: () => frames, chunksPerFrame: 4 })
    const drawn = new Set<number>()
    do {
      for (const chunk of Effect.runSync(queue.drain).changed) drawn.add(chunk.cx)
      queue.enqueue({ changed: chunks.slice(0, 1), removed: [] })
      frames += 1
    } while (firstView() < 1)
    expect(drawn.size).toBe(9)
  })

  it.each([
    ['there is no WebGL2 context', () => null],
    ['a lost context gives no fence', () => gpu({ fence: null }).context],
    ['waiting for the fence fails', () => {
      const failing = gpu()
      failing.state.status = WAIT_FAILED
      return failing.context
    }],
  ])('does not hold the player back when %s', (_name, context) => {
    expect(createFirstView({ context: context(), dimension: overworld, residentChunks: () => 0, framesDrawn: () => 1, chunksPerFrame: 4 })()).toBe(1)
  })
})

describe('loading screen', () => {
  const focus = vi.fn()

  beforeEach(() => {
    const root = {
      addEventListener: () => {},
      removeEventListener: () => {},
      replaceChildren: () => {},
      querySelector: () => ({ focus }),
    }
    vi.stubGlobal('document', { getElementById: () => root, querySelector: () => root, body: { setAttribute: () => {} } })
    vi.stubGlobal('window', { location: { search: '' }, setInterval: () => 0, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {} })
  })

  afterEach(() => {
    shown.models.length = 0
    focus.mockClear()
    vi.unstubAllGlobals()
  })

  it('offers start only once the first view is on screen', () => {
    const loading = createHostLoading()
    loading.startLoading({ metadata: undefined, multiplayer: false })
    const firstView = vi.fn(() => 0)
    const latest = (): LoadingModel => shown.models.at(-1) as LoadingModel

    loading.renderLoading(firstView)
    loading.renderLoading(firstView)
    expect(latest()).toMatchObject({ phase: 'loading', stage: 3, fraction: 0 })
    loading.renderLoading(firstView.mockReturnValue(0.5))
    expect(latest()).toMatchObject({ phase: 'loading', stage: 3, fraction: 0.5 })
    expect(focus).not.toHaveBeenCalled()

    loading.renderLoading(firstView.mockReturnValue(1))
    expect(latest()).toMatchObject({ phase: 'ready' })
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('keeps focus out of the game behind it until the player starts, even after a pause', () => {
    const loading = createHostLoading()
    const gameShell = { hidden: true, inert: false }
    const focusable = startHostSessionDisplay(gameShell, { kind: 'load', sessionId: 'world' }, loading)
    loading.onStart(() => { focusable.sync() })
    expect(gameShell).toEqual({ hidden: false, inert: true })

    focusable.inert = true
    focusable.inert = false
    expect(gameShell.inert).toBe(true)

    loading.renderLoading(() => 1)
    loading.renderLoading(() => 1)
    expect(gameShell.inert).toBe(true)
    shown.start()
    expect(gameShell.inert).toBe(false)

    focusable.inert = true
    expect(gameShell.inert).toBe(true)
  })
})
