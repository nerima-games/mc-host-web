/**
 * The browser's implementation of mc-kernel's Clock Port.
 *
 * Current browser clock adapter.
 *
 * ---------------------------------------------------------------------------
 * This is the one file in the repository allowed to read a real clock
 * ---------------------------------------------------------------------------
 *
 * plan.md §5.1-3 bans reading a global clock and the lint boundary
 * enforces it across `apps`, `index.ts`, `domain`, `scripts` and `test`. The
 * gate's own message names the single legitimate exception: "If this is the
 * adapter that implements the Port, mark the line with a
 * `mc-kernel-allow-time-source` comment." This is that adapter, and the marks
 * below are the only two in the repository.
 *
 * Confining it here is the whole point. Every stage in every module receives
 * time as `dt` or reads `ClockPort`, so a replay driven by `FixedClockLayer`
 * exercises the same code the browser does — which is what makes the E2E suite
 * able to blame the game rather than the schedule.
 *
 * `performance.now()` and NOT `Date.now()` for the monotonic reading: the wall
 * clock steps backwards across an NTP correction or a DST change, and a
 * negative `dt` reaches `DeltaTimeSecs`, whose refinement rejects it — a crash
 * at 02:00 on the last Sunday in October.
 */
import { Effect, Layer } from 'effect'
import {
  ClockPort,
  EpochMillis,
  MonotonicTimeSecs,
  type ClockService,
} from '@nerima-games/mc-kernel'

/**
 * `performance.now()` is milliseconds since the page's time origin; the Port is
 * in seconds. The origin is unspecified by the Port's contract, so the division
 * is the whole conversion — no epoch is added, and adding one would invite
 * somebody to subtract two monotonic readings taken in different tabs.
 */
const realBrowserClock: ClockService = {
  // The escape-hatch marker is checked PER LINE, so it sits on the line that
  // carries the reading rather than above it. Learned the hard way: the first
  // draft put both markers on the preceding comment line and the lint gate
  // reported both readings, correctly.
  monotonicSecs: Effect.sync(() => MonotonicTimeSecs(performance.now() / 1000)), // mc-kernel-allow-time-source
  wallClockEpochMillis: Effect.sync(() => EpochMillis(Date.now())), // mc-kernel-allow-time-source
}

declare const __SCREENS_DEBUG__: boolean

type ScreensClock = {
  readonly clock: ClockService
  readonly isFrozen: () => boolean
  readonly freeze: () => Effect.Effect<void>
  readonly unfreeze: () => Effect.Effect<void>
}

export const createScreensClock = (source: ClockService): ScreensClock => {
  let frozen: { monotonic: number; wall: number } | undefined
  let monotonicOffset = 0
  let wallOffset = 0
  const clock: ClockService = {
    monotonicSecs: Effect.map(source.monotonicSecs, (now) => MonotonicTimeSecs((frozen?.monotonic ?? now) - monotonicOffset)),
    wallClockEpochMillis: Effect.map(source.wallClockEpochMillis, (now) => EpochMillis((frozen?.wall ?? now) - wallOffset)),
  }
  return {
    clock,
    isFrozen: () => frozen !== undefined,
    freeze: () => Effect.gen(function* () {
      if (frozen === undefined) {
        const monotonic = yield* source.monotonicSecs
        const wall = yield* source.wallClockEpochMillis
        frozen = { monotonic, wall }
      }
    }),
    unfreeze: () => Effect.gen(function* () {
      if (frozen === undefined) return
      const monotonic = yield* source.monotonicSecs
      const wall = yield* source.wallClockEpochMillis
      monotonicOffset += monotonic - frozen.monotonic
      wallOffset += wall - frozen.wall
      frozen = undefined
    }),
  }
}

export const screensClock: ScreensClock | undefined = typeof __SCREENS_DEBUG__ !== 'undefined' && __SCREENS_DEBUG__ ? createScreensClock(realBrowserClock) : undefined
export const browserClock: ClockService = screensClock?.clock ?? realBrowserClock

/**
 * The Layer `runFrameWith` discharges.
 */
export const BrowserClockLayer: Layer.Layer<ClockPort> = Layer.succeed(ClockPort, browserClock)
