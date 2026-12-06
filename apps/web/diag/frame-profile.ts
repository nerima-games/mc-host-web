import { Effect } from 'effect'

type Phase = 'input' | 'movement' | 'postFrame' | 'gameplay' | 'stream' | 'stages' | 'presentation'
type Tick = { index: number; id: number; start: number; duration: number; phases: Record<string, number>; stages: Record<string, number>; plate?: unknown }
type Frame = {
  id: number
  start: number
  interval: number
  duration: number
  ticks: number
  overloaded: boolean
  paused: boolean
  measurement: boolean
  chunksLoaded: number
  chunksGenerated: number
  chunksMeshed: number
  stageTimes: Record<string, number>
  tickRecords: Tick[]
  plate?: unknown
  phases: Record<Phase, number>
}

declare global {
  interface Window { __mcFrameProfile?: Frame[]; __mcPlateProfile?: boolean; __mcProfileWindow?: boolean }
}

const enabled = (import.meta as ImportMeta & { env?: { VITE_FRAME_PROFILE?: string } }).env?.VITE_FRAME_PROFILE === '1'
let current: Frame | undefined
let previousStart: number | undefined
let frameId = 0
let currentTick: Tick | undefined
let droppedFrames = 0

export const beginProfileFrame = (): void => {
  if (!enabled) return
  const start = performance.now()
  current = { id: frameId++, start, interval: previousStart === undefined ? 0 : start - previousStart, duration: 0, ticks: 0,
    overloaded: false, paused: false, measurement: window.__mcProfileWindow === true, chunksLoaded: 0,
    chunksGenerated: 0, chunksMeshed: 0, stageTimes: {}, tickRecords: [],
    phases: { input: 0, movement: 0, postFrame: 0, gameplay: 0, stream: 0, stages: 0, presentation: 0 } }
  previousStart = start
}

export const endProfileFrame = (paused: boolean): void => {
  if (current === undefined) return
  current.duration = performance.now() - current.start
  current.paused = paused
  const frames = window.__mcFrameProfile ??= []
  frames.push(current)
  if (frames.length > 4096) { frames.shift(); droppedFrames += 1 }
  window.__mcProfileDroppedFrames = droppedFrames
  current = undefined
}

declare global { interface Window { __mcProfileDroppedFrames?: number } }

export const beginProfileTick = (index: number, id: number): void => {
  if (current === undefined) return
  currentTick = { index, id, start: performance.now(), duration: 0, phases: {}, stages: {} }
  current.tickRecords.push(currentTick)
}
export const endProfileTick = (): void => {
  if (currentTick !== undefined) currentTick.duration = performance.now() - currentTick.start
  currentTick = undefined
}
export const profileTickPlate = (sample: () => unknown): void => {
  if (currentTick !== undefined && window.__mcPlateProfile === true) currentTick.plate = sample()
}

export const profileStep = (ticks: number, overloaded: boolean): void => {
  if (current !== undefined) { current.ticks = ticks; current.overloaded = overloaded }
}

export const profileChunkLoad = (): void => { if (current !== undefined) current.chunksLoaded += 1 }
export const profileChunkGenerated = (): void => { if (current !== undefined) current.chunksGenerated += 1 }
export const profileChunkMeshed = (): void => { if (current !== undefined) current.chunksMeshed += 1 }

export const profileStage = <A, E, R>(id: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    if (current === undefined) return work
    const frame = current
    const tick = currentTick
    const start = performance.now()
    return work.pipe(Effect.ensuring(Effect.sync(() => {
      const elapsed = performance.now() - start
      frame.stageTimes[id] = (frame.stageTimes[id] ?? 0) + elapsed
      if (tick !== undefined) tick.stages[id] = (tick.stages[id] ?? 0) + elapsed
    })))
  })

export const profilePlate = (sample: () => unknown): void => {
  if (current !== undefined && window.__mcPlateProfile === true) current.plate = sample()
}

export const startProfilePhase = (phase: Phase): (() => void) => {
  const frame = current
  const tick = currentTick
  if (frame === undefined) return () => {}
  const start = performance.now()
  return () => { const elapsed = performance.now() - start; frame.phases[phase] += elapsed; if (tick !== undefined) tick.phases[phase] = (tick.phases[phase] ?? 0) + elapsed }
}

export const profileSync = <A>(phase: Phase, work: () => A): A => {
  if (current === undefined) return work()
  const frame = current
  const tick = currentTick
  const start = performance.now()
  try { return work() } finally { const elapsed = performance.now() - start; frame.phases[phase] += elapsed; if (tick !== undefined) tick.phases[phase] = (tick.phases[phase] ?? 0) + elapsed }
}

export const profileEffect = <A, E, R>(phase: Phase, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    if (current === undefined) return work
    const frame = current
    const tick = currentTick
    const start = performance.now()
    return work.pipe(Effect.ensuring(Effect.sync(() => { const elapsed = performance.now() - start; frame.phases[phase] += elapsed; if (tick !== undefined) tick.phases[phase] = (tick.phases[phase] ?? 0) + elapsed })))
  })
