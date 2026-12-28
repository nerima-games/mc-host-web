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

const overworld = () => 'overworld' as const

describe('first view', () => {
  it.each([9, 25])('waits three drawn frames when all %i chunks were meshed before drawing', (residents) => {
    let frames = 0
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => residents, framesDrawn: () => frames, chunksPerFrame: 4, initiallyMeshed: true })
    expect(firstView()).toBe(0)
    frames = 2
    expect(firstView()).toBe(2 / 3)
    frames = 3
    expect(firstView()).toBe(1)
  })

  it('uses the original frame count when the initial mesh is incomplete', () => {
    let frames = 3
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => 25, framesDrawn: () => frames, chunksPerFrame: 4 })
    expect(firstView()).toBe(1 / 3)
    frames = 9
    expect(firstView()).toBe(1)
  })

  it('uses the original count after changing dimension from a premeshed view', () => {
    let frames = 2
    let dimension: 'nether' | 'overworld' = 'overworld'
    const firstView = createFirstView({ dimension: () => dimension, residentChunks: () => 9, framesDrawn: () => frames, chunksPerFrame: 4, initiallyMeshed: true })
    dimension = 'nether'
    expect(firstView()).toBe(0)
    frames += 3
    expect(firstView()).toBe(3 / 5)
    frames += 2
    expect(firstView()).toBe(1)
  })
  it('waits until every resident chunk is meshed and the frames in flight are drawn', () => {
    let frames = 0
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => 9, framesDrawn: () => frames, chunksPerFrame: 4 })
    const shares = Array.from({ length: 7 }, () => {
      const share = firstView()
      frames += 1
      return share
    })
    expect(shares).toEqual([0, 1 / 5, 2 / 5, 3 / 5, 4 / 5, 1, 1])
  })

  it('does not wait longer when more chunks load meanwhile', () => {
    let residents = 9
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => residents, framesDrawn: () => 5, chunksPerFrame: 4 })
    residents = 400
    expect(firstView()).toBe(1)
  })

  it('does not advance while a paused game draws nothing', () => {
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => 9, framesDrawn: () => 1, chunksPerFrame: 4 })
    expect(Array.from({ length: 10 }, firstView)).toEqual(Array.from({ length: 10 }, () => 1 / 5))
  })

  it('counts no frame drawn before a change of dimension that came before the first call', () => {
    let dimension: 'nether' | 'overworld' = 'nether'
    const firstView = createFirstView({ dimension: () => dimension, residentChunks: () => 4, framesDrawn: () => 1, chunksPerFrame: 4 })
    dimension = 'overworld'
    expect(firstView()).toBe(0)
  })

  it.each([
    ['before every chunk is meshed', 2],
    ['while the last frames are in flight', 4],
  ])('starts again when the dimension changes %s', (_name, framesBefore) => {
    let frames = 0
    let dimension: 'nether' | 'overworld' = 'nether'
    const residents = { nether: 9, overworld: 5 }
    const firstView = createFirstView({ dimension: () => dimension, residentChunks: () => residents[dimension], framesDrawn: () => frames, chunksPerFrame: 4 })
    firstView()
    frames = framesBefore
    expect(firstView()).toBe(framesBefore / 5)

    dimension = 'overworld'
    expect(firstView()).toBe(0)
    frames += 3
    expect(firstView()).toBe(3 / 4)
    frames += 1
    expect(firstView()).toBe(1)
  })

  it('counts enough frames for each waiting chunk, even while one is edited every frame', () => {
    const chunks = Array.from({ length: 9 }, (_, cx) => chunkCoord(ChunkAxis(cx), ChunkAxis(0)))
    const queue = Result.getOrThrow(makeBudgetedDirtySource({ drain: Effect.succeed({ changed: [], removed: [] }) }, 4))
    queue.enqueue({ changed: chunks, removed: [] })
    let frames = 0
    const firstView = createFirstView({ dimension: overworld, residentChunks: () => chunks.length, framesDrawn: () => frames, chunksPerFrame: 4 })
    const drawn = new Set<number>()
    do {
      for (const chunk of Effect.runSync(queue.drain).changed) drawn.add(chunk.cx)
      queue.enqueue({ changed: chunks.slice(0, 1), removed: [] })
      frames += 1
    } while (firstView() < 1)
    expect(drawn.size).toBe(9)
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

  it('shows render preparation progress before drawing begins', () => {
    const loading = createHostLoading()
    loading.startLoading({ metadata: undefined, multiplayer: false })
    loading.reportLoading({ kind: 'preparing', stage: 'render-preparation', progress: 0.875 })
    expect(shown.models.at(-1)).toMatchObject({ phase: 'loading', stage: 2, fraction: 0.5 })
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
