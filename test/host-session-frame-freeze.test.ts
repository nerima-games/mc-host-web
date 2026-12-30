import { describe, expect, it, vi } from 'vitest'
import { Effect, Exit } from 'effect'
import { DeltaTimeSecs, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { createHostFrameState, runHostSessionFrame } from '../apps/web/entrypoints/host-frame'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { makeInputService } from '@nerima-games/mc-render'
import { makeFixedStepFrameLoop } from '../apps/web/tick/fixed-step-frame'
import { consumeTouchLook } from '../apps/web/touch-input'
import { makeStageTimings } from '../apps/web/entrypoints/host-frame-metrics'

// Only the fields the freeze guard and the first reads touch are real; a frame that
// gets past the guard runs into the missing ones, which these tests do not look at.
const frameWith = (isFrozen: (() => boolean) | undefined, readNow: () => MonotonicTimeSecs) =>
  runHostSessionFrame({ frameBoundary: { frame: (body: Effect.Effect<unknown>) => body }, isFrozen, readNow } as never)

describe('runHostSessionFrame while frozen', () => {
  it('returns before reading the clock or touching any frame state', async () => {
    const readNow = vi.fn(() => MonotonicTimeSecs(1))
    const exit = await Effect.runPromiseExit(frameWith(() => true, readNow))
    expect(Exit.isSuccess(exit)).toBe(true)
    expect(readNow).not.toHaveBeenCalled()
  })

  it.each([
    ['not frozen', () => false],
    ['without a frozen probe', undefined],
  ])('runs the frame when %s', async (_name, isFrozen) => {
    const readNow = vi.fn(() => MonotonicTimeSecs(1))
    await Effect.runPromiseExit(frameWith(isFrozen, readNow))
    expect(readNow).toHaveBeenCalledOnce()
  })
})

it('drains incoming multiplayer messages during paused frames', async () => {
  const input = await Effect.runPromise(makeInputService())
  const fixedStep = await Effect.runPromise(makeFixedStepFrameLoop())
  const state = createHostFrameState()
  const hostInput = createHostInputState()
  let now = 0
  let incoming = 0
  const received: number[] = []
  const measurements: string[] = []
  const timings = makeStageTimings({ now: () => 0, measure: (name) => { measurements.push(name) }, clearMeasures: () => {} })
  const drains = {
    multiplayer: vi.fn(() => Effect.void),
    crafting: vi.fn(),
    anvil: vi.fn(),
    enchanting: vi.fn(),
    playerDamage: vi.fn(),
  }
  const frame = () => runHostSessionFrame({
    frameBoundary: { frame: (body: Effect.Effect<unknown>) => body },
    readNow: () => MonotonicTimeSecs(now),
    beginStageTimings: () => {}, timings, renderLoading: () => {}, renderSaveIndicator: () => {}, renderNetwork: () => {},
    pollGamepad: Effect.void, input, fixedStep, previousFrameSecs: state.previousFrameSecs,
    ticksTotal: state.ticksTotal, processedFrames: state.processedFrames, appliedMovement: state.appliedMovement, firstFrameSecs: 0.05, clampDelta: (raw: number) => DeltaTimeSecs(raw),
    markSessionDirty: () => {}, paused: () => true, updateHeldToolInput: () => Effect.void,
    multiplayerInboundStage: { run: () => Effect.sync(() => { received.push(incoming); incoming = 0 }) },
    h5a: {
      state: { ...hostInput, touchLookState: hostInput.touchLook, previousSecs: state.previousSecs },
      touchLook: { consume: consumeTouchLook }, paused: () => true, travelling: () => false,
      playerIsDead: () => false, overlayOpen: () => false, renderCrosshair: () => {},
      drainMultiplayerInbound: drains.multiplayer, drainCraftingInbound: drains.crafting, drainAnvilInbound: drains.anvil,
      drainEnchantingInbound: drains.enchanting, drainPlayerDamageInbound: drains.playerDamage,
    },
  } as never)
  for (let tick = 0; tick < 1100; tick++) {
    incoming += 1
    now += 0.05
    await Effect.runPromise(frame())
  }
  now += 0.1
  await Effect.runPromise(frame())
  expect(received.reduce((sum, count) => sum + count, 0)).toBe(1100)
  expect(incoming).toBe(0)
  expect(measurements.filter((name) => name === 'host:tick')).toHaveLength(received.length)
  for (const drain of Object.values(drains)) expect(drain).toHaveBeenCalledTimes(received.length)
})
