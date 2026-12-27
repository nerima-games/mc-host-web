import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import {
  ADAPTIVE_QUALITY_POLICY,
  advanceAdaptiveQuality,
  createAdaptiveQualityState,
  QUALITY_PRESETS,
  recordAdaptiveFrameTime,
  type AdaptiveQualityChange,
  type GraphicsQuality,
  type QualityPreset,
} from '@nerima-games/mc-render'

import type { PlayerSettingsV1 } from '../settings'

export type GraphicsSettings = Pick<PlayerSettingsV1, 'graphicsQuality' | 'adaptiveQuality'>

export type AdaptiveObservation = {
  readonly enabled: boolean
  /** Presets below the one the player chose. */
  readonly step: number
  /** On the clock of `performance.now()`. */
  readonly lastChangeAtMs: number | null
  readonly reason: Exclude<AdaptiveQualityChange, 'none'> | null
}

export type HostGraphicsQuality = {
  readonly preset: () => QualityPreset
  readonly quality: () => GraphicsQuality
  readonly adaptive: () => AdaptiveObservation
  readonly apply: (settings: GraphicsSettings) => void
  /** `nowSecs` is the render clock itself: the simulation's clamped delta would hide every slow frame. */
  readonly observeFrame: (nowSecs: number) => void
}

// Half the run of slow frames that lowers the preset, so one long stall cannot lower it alone.
const AVERAGED_FRAMES = ADAPTIVE_QUALITY_POLICY.sustainedFrames / 2

// mc-render 0.20.0 has no bright pass or sun position for its god rays: they add the picture to
// itself around the centre of the screen, which brightens everything, at night too.
const PRESETS: Readonly<Record<QualityPreset, GraphicsQuality>> = {
  ...QUALITY_PRESETS,
  ultra: { ...QUALITY_PRESETS.ultra, godRaysEnabled: false },
}

const UNCHANGED = { step: 0, lastChangeAtMs: null, reason: null } as const

/**
 * The graphics preset in use. The player's choice, or `low` on a software
 * renderer and `high` elsewhere when there is none, is the upper limit; slow
 * frames, or two seconds of very slow ones, lower the preset below it, and it returns when frames are fast again.
 * A preset that proves too slow a second time is not tried again until the
 * player changes a graphics setting.
 */
export const createHostGraphicsQuality = (
  softwareRenderer: boolean,
  initial: GraphicsSettings,
  publish: (preset: QualityPreset, adaptive: boolean) => void,
): HostGraphicsQuality => {
  const limitOf = ({ graphicsQuality }: GraphicsSettings): QualityPreset =>
    graphicsQuality ?? (softwareRenderer ? 'low' : 'high')
  let limit = limitOf(initial)
  let chosen = initial.graphicsQuality
  let enabled = initial.adaptiveQuality
  let preset = limit
  let change: Omit<AdaptiveObservation, 'enabled'> = UNCHANGED
  let state = createAdaptiveQualityState()
  let returnedTo: QualityPreset | undefined
  let tooSlow: QualityPreset | undefined
  let recentSecs: ReadonlyArray<number> = []

  publish(preset, enabled)

  return {
    preset: () => preset,
    quality: () => PRESETS[preset],
    adaptive: () => ({ enabled, ...change }),
    apply: (settings) => {
      if (settings.graphicsQuality === chosen && settings.adaptiveQuality === enabled) return
      chosen = settings.graphicsQuality
      limit = limitOf(settings)
      enabled = settings.adaptiveQuality
      preset = limit
      change = UNCHANGED
      state = createAdaptiveQualityState()
      returnedTo = undefined
      tooSlow = undefined
      publish(preset, enabled)
    },
    observeFrame: (nowSecs) => {
      const frameSecs = nowSecs - (recentSecs.at(-1) ?? nowSecs)
      recentSecs = [...recentSecs, nowSecs].slice(-(AVERAGED_FRAMES + 1))
      const elapsedSecs = nowSecs - recentSecs[0]!
      if (!enabled || elapsedSecs <= 0) return
      const averageFps = recentSecs.length > AVERAGED_FRAMES ? AVERAGED_FRAMES / elapsedSecs : Number.NaN
      const recorded = frameSecs > 0 ? recordAdaptiveFrameTime(state, DeltaTimeSecs(frameSecs)) : state
      const next = advanceAdaptiveQuality(recorded, preset, averageFps)
      if (next.change === 'recover' && (preset === limit || next.preset === tooSlow)) {
        state = createAdaptiveQualityState()
        return
      }
      state = next.state
      if (next.change === 'none') return
      if (next.change === 'recover') returnedTo = next.preset
      else if (returnedTo === preset) tooSlow = preset
      preset = next.preset
      change = {
        step: change.step + (next.change === 'recover' ? -1 : 1),
        lastChangeAtMs: nowSecs * 1_000,
        reason: next.change,
      }
      publish(preset, enabled)
    },
  }
}
