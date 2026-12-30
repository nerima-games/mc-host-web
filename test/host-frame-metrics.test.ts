import { Effect, Exit } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeGpuFrameTimer, makeStageTimings } from '../apps/web/entrypoints/host-frame-metrics'

type Camera = Parameters<ReturnType<ReturnType<typeof makeGpuFrameTimer>['timeDraws']>['draw']>[0]
const CAMERA = {} as Camera

const timeline = () => {
  let clock = 0
  const entries: Array<{ name: string; duration: number }> = []
  return {
    entries,
    advance: (milliseconds: number) => { clock += milliseconds },
    performance: {
      now: () => clock,
      measure: (name: string, { start, end }: { start: number; end: number }) => { entries.push({ name, duration: end - start }) },
      clearMeasures: (name: string) => {
        for (let index = entries.length - 1; index >= 0; index -= 1) if (entries[index]!.name === name) entries.splice(index, 1)
      },
    },
  }
}

describe('stage timings', () => {
  it('records every run under its stage id and drops the previous frame', () => {
    const { advance, entries, performance } = timeline()
    entries.push({ name: 'not-a-stage', duration: 1 })
    const timings = makeStageTimings(performance)
    const run = (id: string, milliseconds: number) =>
      Effect.runSync(timings.timed(id, Effect.sync(() => { advance(milliseconds) })))
    timings.beginFrame()
    run('sim:physics', 3)
    run('sim:physics', 4)
    run('render:draw', 5)
    expect(entries.slice(1)).toEqual([
      { name: 'sim:physics', duration: 3 },
      { name: 'sim:physics', duration: 4 },
      { name: 'render:draw', duration: 5 },
    ])
    timings.beginFrame()
    expect(entries).toEqual([{ name: 'not-a-stage', duration: 1 }])
  })

  it('records a stage that defects and keeps the defect', () => {
    const { entries, performance } = timeline()
    const exit = Effect.runSyncExit(makeStageTimings(performance).timed('render:draw', Effect.die('defect')))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(entries).toHaveLength(1)
  })

  it.each(['continue', 'halt'] as const)('preserves the tick outcome %s', (outcome) => {
    const { entries, performance } = timeline()
    const result = Effect.runSync(makeStageTimings(performance).timed('host:tick', Effect.succeed(outcome)))
    expect(result).toBe(outcome)
    expect(entries.map((entry) => entry.name)).toEqual(['host:tick'])
  })
})

const EXTENSION = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }
const DEBUG_INFO = { UNMASKED_RENDERER_WEBGL: 3 }

const gl = (options: { readonly timer: boolean; readonly beginThrows?: boolean }) => {
  const state = { available: false, disjoint: false, nanoseconds: 0, calls: [] as string[] }
  const context = {
    QUERY_RESULT_AVAILABLE: 10,
    QUERY_RESULT: 11,
    getExtension: (name: string) => {
      if (name === 'WEBGL_debug_renderer_info') return DEBUG_INFO
      return options.timer ? EXTENSION : null
    },
    getParameter: (parameter: number) => parameter === DEBUG_INFO.UNMASKED_RENDERER_WEBGL ? 'Test GPU' : state.disjoint,
    createQuery: () => ({}),
    deleteQuery: () => {},
    beginQuery: () => {
      if (options.beginThrows === true) throw new Error('lost')
      state.calls.push('begin')
    },
    endQuery: () => { state.calls.push('end') },
    getQueryParameter: (_query: unknown, parameter: number) => parameter === 10 ? state.available : state.nanoseconds,
  }
  return { state, context: context as unknown as WebGL2RenderingContext }
}

const portOf = (calls: string[]) => ({
  draw: () => Effect.sync(() => { calls.push('draw') }),
  resize: () => Effect.void,
  setPostProcessingChain: () => Effect.void,
})

describe('GPU frame timer', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('times the draw and keeps the last result while the next one is pending', () => {
    const { context, state } = gl({ timer: true })
    const timer = makeGpuFrameTimer(context, false)
    const port = timer.timeDraws(portOf(state.calls))
    const draw = () => Effect.runSync(port.draw(CAMERA))
    draw()
    expect(state.calls).toEqual(['begin', 'draw', 'end'])
    expect(timer.observe()).toEqual({ timerAvailable: true, gpuMs: null, renderer: 'Test GPU', software: false })
    draw()
    expect(state.calls).toEqual(['begin', 'draw', 'end', 'draw'])
    Object.assign(state, { available: true, nanoseconds: 2_500_000 })
    draw()
    expect(timer.observe().gpuMs).toBe(2.5)
    state.available = false
    draw()
    expect(timer.observe().gpuMs).toBe(2.5)
  })

  it('ends the measurement of a draw that fails', () => {
    const { context, state } = gl({ timer: true })
    const port = makeGpuFrameTimer(context, false).timeDraws({ ...portOf(state.calls), draw: () => Effect.fail('draw') })
    expect(Exit.isFailure(Effect.runSyncExit(port.draw(CAMERA)))).toBe(true)
    expect(state.calls).toEqual(['begin', 'end'])
  })

  it.each([
    ['the extension is missing', () => gl({ timer: false }).context, 'Test GPU'],
    ['there is no WebGL2 context', () => null, null],
  ])('reports no time and still draws when %s', (_name, context, renderer) => {
    const calls: string[] = []
    const timer = makeGpuFrameTimer(context(), true)
    Effect.runSync(timer.timeDraws(portOf(calls)).draw(CAMERA))
    expect(calls).toEqual(['draw'])
    expect(timer.observe()).toEqual({ timerAvailable: false, gpuMs: null, renderer, software: true })
  })

  it('withdraws the measurement, not the frame, when the driver rejects a query', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { context, state } = gl({ timer: true, beginThrows: true })
    const timer = makeGpuFrameTimer(context, false)
    const port = timer.timeDraws(portOf(state.calls))
    Effect.runSync(port.draw(CAMERA))
    Effect.runSync(port.draw(CAMERA))
    expect(state.calls).toEqual(['draw', 'draw'])
    expect(timer.observe()).toMatchObject({ timerAvailable: false, gpuMs: null })
    expect(warn).toHaveBeenCalledOnce()
  })
})
