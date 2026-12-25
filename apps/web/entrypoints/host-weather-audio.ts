import { Effect } from 'effect'
import {
  AudioDurationSecs,
  AudioFrequencyHz,
  AudioGain,
  AudioHandleId,
  AudioPan,
  AudioSampleId,
  AudioSampleUrl,
  CUE_DEFINITIONS,
  type AudioSampleSource,
  type ToneHandle,
  type WeatherAudioHandle,
  type WeatherAudioPort,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import caveAmbientUrl from '../../../node_modules/@nerima-games/mc-audio/audio/effects/generated/caveAmbient.ogg?url&no-inline'
import rainAmbientUrl from '../../../node_modules/@nerima-games/mc-audio/audio/effects/generated/rainAmbient.ogg?url&no-inline'

// Each literal satisfies its mc-audio brand's check, so the constructors cannot
// throw here.
export const AMBIENT_LOOP_DURATION_SECS: AudioDurationSecs = AudioDurationSecs(3600)
export const CENTERED_PAN: AudioPan = AudioPan(0)
const THUNDER_CLAP_DURATION_SECS = AudioDurationSecs(1.8)
const THUNDER_CLAP_FREQUENCY = AudioFrequencyHz(46)

/** Ambient cues play the recordings mc-audio ships; its procedural samples are short plain tones. */
export const withBundledAmbientSamples = (
  manifest: ReadonlyMap<AudioSampleId, AudioSampleSource>,
): ReadonlyMap<AudioSampleId, AudioSampleSource> =>
  new Map(manifest)
    .set(AudioSampleId('rainAmbient'), { kind: 'url', url: AudioSampleUrl(rainAmbientUrl) })
    .set(AudioSampleId('caveAmbient'), { kind: 'url', url: AudioSampleUrl(caveAmbientUrl) })

type RainLoop = { gain: AudioGain; tone: ToneHandle | undefined }

/** Plays mc-audio's weather plan at each cue's base gain, which the plan does not include. */
export const makeWeatherAudioPort = (
  backend: Pick<WebAudioBackend, 'playTone' | 'stopTone' | 'setToneGain'>,
): { readonly port: WeatherAudioPort; readonly clearPendingThunder: () => void } => {
  const rain = CUE_DEFINITIONS.rainAmbient
  const rainToneGain = (gain: AudioGain): AudioGain => AudioGain(gain * rain.baseGain)
  // Handles are keyed by object identity, not by id: the controller passes both
  // loop and thunder handles to `release`, and an id lookup would let releasing
  // a loop cancel an unrelated pending thunder clap.
  let nextHandleId = 0
  const loops = new Map<WeatherAudioHandle, RainLoop>()
  const pendingThunder = new Map<WeatherAudioHandle, number>()
  // The counter starts at 0 and only increments, so AudioHandleId's check cannot fail.
  const makeHandle = (): WeatherAudioHandle => ({ id: AudioHandleId(nextHandleId++) })
  const port: WeatherAudioPort = {
    // mc-audio's WeatherLoopKind has the single member 'rain', so every loop is rain.
    createLoop: (_kind, initialGain) => {
      const handle = makeHandle()
      const loop: RainLoop = { gain: initialGain, tone: undefined }
      loops.set(handle, loop)
      // Not runSync: the backend fetches and decodes an uncached sample first.
      // The controller may stop or retune the loop before that finishes.
      void Effect.runPromise(backend.playTone({
        soundId: AudioSampleId('rainAmbient'),
        durationSecs: AMBIENT_LOOP_DURATION_SECS,
        frequency: rain.frequency,
        gain: rainToneGain(initialGain),
        loop: true,
        pan: CENTERED_PAN,
        wave: rain.wave,
      })).then((tone) => {
        if (!loops.has(handle)) return Effect.runPromise(backend.stopTone(tone))
        loop.tone = tone
        if (loop.gain === initialGain) return undefined
        return Effect.runPromise(backend.setToneGain(tone, rainToneGain(loop.gain)))
      }).catch(() => undefined)
      return handle
    },
    // Called every frame, so an unchanged gain must not cut the attack ramp short.
    setLoopGain: (handle, gain) => {
      const loop = loops.get(handle)
      if (loop === undefined || loop.gain === gain) return
      loop.gain = gain
      if (loop.tone !== undefined) Effect.runSync(backend.setToneGain(loop.tone, rainToneGain(gain)))
    },
    stopLoop: (handle) => {
      const tone = loops.get(handle)?.tone
      loops.delete(handle)
      if (tone !== undefined) Effect.runSync(backend.stopTone(tone))
    },
    playThunder: ({ delaySecs, gain, pan }) => {
      const handle = makeHandle()
      const timeout = window.setTimeout(() => {
        pendingThunder.delete(handle)
        Effect.runSync(backend.playTone({
          durationSecs: THUNDER_CLAP_DURATION_SECS,
          frequency: THUNDER_CLAP_FREQUENCY,
          gain: AudioGain(gain * CUE_DEFINITIONS.thunderClap.baseGain),
          loop: false,
          pan,
          wave: 'sawtooth',
        }))
      }, delaySecs * 1_000)
      pendingThunder.set(handle, timeout)
      return handle
    },
    release: (handle) => {
      const timeout = pendingThunder.get(handle)
      if (timeout !== undefined) {
        window.clearTimeout(timeout)
        pendingThunder.delete(handle)
      }
    },
  }
  return {
    port,
    clearPendingThunder: () => {
      for (const timeout of pendingThunder.values()) window.clearTimeout(timeout)
      pendingThunder.clear()
    },
  }
}
