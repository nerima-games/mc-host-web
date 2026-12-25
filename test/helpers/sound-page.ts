import { createOriginalSampleManifest, horizontalListenerForward, SOUND_CUE_IDS, AudioVolume } from '@nerima-games/mc-audio'
import { AngleRadians, position, PositionAxis } from '@nerima-games/mc-kernel'
import { Effect, Result } from 'effect'

import { makeHostAudioRuntime } from '../../apps/web/entrypoints/host-audio-runtime'
import { withBundledAmbientSamples } from '../../apps/web/entrypoints/host-weather-audio'
import { DEFAULT_PLAYER_SETTINGS } from '../../apps/web/settings'

/**
 * Loaded into an empty page by `e2e/catalog/exec/s14-directions.catalog.ts`. It builds the game's own
 * audio, sends the speakers' signal to meters instead, and plays one cue at a time.
 */

export type Levels = { readonly left: number; readonly right: number }
export type SoundPage = {
  readonly cues: ReadonlyArray<string>
  /** Plays `cue` that many blocks to the right of and behind the listener, and measures both speakers. */
  readonly measure: (cue: string, right: number, behind: number, volume: number) => Promise<Levels>
}

// The meters look back over this many samples: 0.68 s at 48 kHz.
const WINDOW_SAMPLES = 32_768
// The longest cue lasts 0.34 s; the rest is the delay before it reaches the meters.
const LONGEST_CUE_SECS = 0.5
const ATTEMPTS = 5

type Meters = { readonly context: BaseAudioContext; readonly input: AudioNode; readonly left: AnalyserNode; readonly right: AnalyserNode }
let meters: Meters | undefined

// Unbound on purpose: each call supplies the node it connects.
const connect = AudioNode.prototype.connect as (this: AudioNode, ...rest: unknown[]) => unknown
const metersOf = (context: BaseAudioContext): Meters => {
  if (meters?.context === context) return meters
  const input = context.createGain()
  // A mono signal reaches both speakers.
  input.channelCount = 2
  input.channelCountMode = 'explicit'
  const splitter = context.createChannelSplitter(2)
  const [left, right] = [context.createAnalyser(), context.createAnalyser()]
  left.fftSize = WINDOW_SAMPLES
  right.fftSize = WINDOW_SAMPLES
  connect.call(input, splitter)
  connect.call(splitter, left, 0)
  connect.call(splitter, right, 1)
  // An analyser runs only while something downstream reaches the speakers.
  const silence = context.createGain()
  silence.gain.value = 0
  connect.call(left, silence)
  connect.call(right, silence)
  connect.call(silence, context.destination)
  meters = { context, input, left, right }
  return meters
}
AudioNode.prototype.connect = function (this: AudioNode, target: unknown, ...rest: unknown[]): unknown {
  return target instanceof AudioDestinationNode
    ? connect.call(this, metersOf(this.context).input)
    : connect.call(this, target, ...rest)
} as typeof AudioNode.prototype.connect
// A cue varies its pitch by chance, which would change its level between two plays.
Math.random = () => 0.5

const axis = (value: number) => PositionAxis(value)
const { audio, audioBackend } = makeHostAudioRuntime({
  settings: { ...DEFAULT_PLAYER_SETTINGS, masterVolume: Result.getOrThrow(AudioVolume.result(1)) },
  sampleManifest: withBundledAmbientSamples(Result.getOrThrow(createOriginalSampleManifest())),
  listener: () => position(axis(0), axis(64), axis(0)),
  // Yaw 0 looks toward -z, so +x is on the right and +z is behind.
  listenerForward: () => horizontalListenerForward(AngleRadians(0)),
})

const loudness = (analyser: AnalyserNode): number => {
  const samples = new Float32Array(WINDOW_SAMPLES)
  analyser.getFloatTimeDomainData(samples)
  return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
}
const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, milliseconds) })
const until = async (what: string, holds: () => boolean): Promise<void> => {
  for (let waited = 0; !holds(); waited += 10) {
    if (waited > 20_000) throw new Error(`waited 20 s for ${what}`)
    await pause(10)
  }
}

const sound: SoundPage = {
  cues: SOUND_CUE_IDS,
  measure: async (name, right, behind, volume) => {
    const cue = SOUND_CUE_IDS.find((id) => id === name)
    if (cue === undefined) throw new Error(`no cue is called ${name}`)
    audio.configure({ masterVolume: Result.getOrThrow(AudioVolume.result(1)), sfxVolume: Result.getOrThrow(AudioVolume.result(volume)), audioEnabled: true })
    const idle = () => Number(Effect.runSync(audioBackend.report).activeTones) === 0
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      await until('the last sound to end', idle)
      if (meters !== undefined) {
        const quietFrom = meters.context.currentTime
        await until('the meters to empty', () => meters!.context.currentTime > quietFrom + WINDOW_SAMPLES / meters!.context.sampleRate)
      }
      audio.play(cue, { position: position(axis(right), axis(64), axis(behind)) })
      if (idle()) throw new Error(`${name} did not start: ${JSON.stringify(Effect.runSync(audioBackend.report))}`)
      const started = meters!.context.currentTime
      await until(`${name} to end`, () => meters!.context.currentTime > started + LONGEST_CUE_SECS)
      const levels = { left: loudness(meters!.left), right: loudness(meters!.right) }
      // A machine that paused too long has already dropped the start of the sound.
      if (meters!.context.currentTime < started + WINDOW_SAMPLES / meters!.context.sampleRate) return levels
    }
    throw new Error(`${name}: the page was never fast enough to read the meters in time`)
  },
}
Object.assign(window, { __s14: sound })

document.addEventListener('click', () => {
  audio.unlock()
  void (async () => {
    await until('the audio to be ready', () => Effect.runSync(audioBackend.report).contextState === 'running')
    // Effects load on the first gesture; one that is still loading would play as a plain tone.
    await pause(3_000)
    document.body.dataset['s14'] = 'ready'
  })()
}, { once: true })
document.body.dataset['s14'] = 'loaded'
