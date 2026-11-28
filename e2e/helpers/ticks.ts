// Mirrors `FIXED_TICK_SECS` and `HOST_MAX_CATCH_UP_TICKS` in
// `apps/web/tick/fixed-step-frame.ts`: the host simulates at 20 Hz and one
// render frame runs at most 10 ticks, which is exactly 0.5 s.
export const FIXED_TICK_SECS = 0.05
export const HOST_MAX_CATCH_UP_TICKS = 10

// Simulated seconds accumulate one `FIXED_TICK_SECS` addition per tick, so a
// difference of two readings is a whole number of ticks up to float noise.
export const ticksBetween = (earlierSecs: number, laterSecs: number): number =>
  Math.round((laterSecs - earlierSecs) / FIXED_TICK_SECS)
