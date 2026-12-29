import {
  makeAudioRuntime as makeEffectAudioRuntime,
  mapAudioEvent,
  type AudioBackend,
  type AudioEvent,
  type AudioEventMapFailure,
  type AudioEventMapping,
  type AudioRuntimeSettings,
  type AudioRuntimeSnapshot,
  type CaptionEvent,
  type CuePlayOptions,
  type SoundCueId,
  type WebAudioBackend,
  type GameAudioHost,
} from '@nerima-games/mc-audio'
import { type ClockPort, type MonotonicTimeSecs, type Position } from '@nerima-games/mc-kernel'
import { Effect, type Layer, Result } from 'effect'

export {
  horizontalListenerForward,
  pruneExpiredCaptionEvents,
  type AudioEvent,
  type AudioEventMapFailure,
  type AudioEventMapping,
  type AudioRuntimeSettings,
  type AudioRuntimeSnapshot,
} from '@nerima-games/mc-audio'
export {
  announceConfirmedPlacements,
  announceInventoryTransition,
  makePlacementAudioLatch,
  type PlacementAudioLatch,
} from '@nerima-games/mx-gameplay'

type RuntimeBackend = AudioBackend & Pick<WebAudioBackend, 'unlock' | 'dispose' | 'preloadSamples'>

export type AudioRuntime = {
  readonly game: GameAudioHost
  readonly play: (cueId: SoundCueId, options?: CuePlayOptions) => void
  readonly unlock: () => void
  readonly visible: (nowSecs: MonotonicTimeSecs) => ReadonlyArray<CaptionEvent>
  readonly snapshot: (nowSecs: MonotonicTimeSecs) => AudioRuntimeSnapshot
  readonly configure: (settings: AudioRuntimeSettings) => void
  readonly close: () => Promise<void>
}

// Browser callers drive audio from synchronous DOM and frame callbacks, so this
// adapter runs mc-audio's Effect runtime at that boundary. Backend defects stay
// contained as before: a cue request is still recorded when playback dies, and
// unlock/dispose rejections do not escape into the caller.
export const makeAudioRuntime = (input: {
  readonly backend: RuntimeBackend
  readonly clockLayer: Layer.Layer<ClockPort>
  readonly listener: () => Position
  readonly listenerForward?: () => Position
  readonly settings?: AudioRuntimeSettings
}): Effect.Effect<AudioRuntime> =>
  Effect.map(makeEffectAudioRuntime(input), (runtime) => {
    let closing: Promise<void> | undefined
    return {
      game: runtime.game,
      play: (cueId, options) => {
        Effect.runSyncExit(runtime.play(cueId, options))
      },
      unlock: () => {
        void Effect.runPromise(runtime.unlock()).catch(() => undefined)
      },
      visible: (nowSecs) => Effect.runSync(runtime.visible(nowSecs)),
      snapshot: (nowSecs) => Effect.runSync(runtime.snapshot(nowSecs)),
      configure: (settings) => {
        Effect.runSyncExit(runtime.configure(settings))
      },
      close: () => {
        closing ??= Effect.runPromise(runtime.close()).catch(() => undefined)
        return closing
      },
    }
  })

// Which cue (and therefore which caption) an event plays is owned by mc-audio's
// mapAudioEvent; the host only forwards. As with play above, the caption is
// recorded even when backend playback dies. A mapping failure plays nothing and
// is returned as-is for the caller to handle.
export const playAudioEvent = (
  audio: Pick<AudioRuntime, 'play'>,
  event: AudioEvent,
  options?: CuePlayOptions,
): Result.Result<AudioEventMapping, AudioEventMapFailure> => {
  const mapping = mapAudioEvent(event)
  if (Result.isSuccess(mapping) && mapping.success.cueId !== null) {
    audio.play(mapping.success.cueId, options)
  }
  return mapping
}

export const makeEnchantCueAtPlayer = (
  audio: Pick<AudioRuntime, 'play'>,
  playerPosition: () => Position,
): (() => void) => () => {
  playAudioEvent(audio, { kind: 'enchant' }, { position: playerPosition() })
}

// A casualty reports once per drop stack and once for its experience.
export const playMobDeaths = (
  audio: Pick<AudioRuntime, 'play'>,
  casualties: ReadonlyArray<Readonly<{ source: string; at: Position }>>,
): void => {
  for (const at of new Map(casualties.map(({ source, at }) => [source, at])).values()) {
    playAudioEvent(audio, { kind: 'mobDeath' }, { position: at })
  }
}
