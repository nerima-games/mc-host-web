import {
  AudioVolume,
  makeWebAudioBackend,
  type AudioSampleId,
  type AudioSampleSource,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import { Effect } from 'effect'

import { makeAudioRuntime, type AudioRuntime } from '../audio-runtime'
import { BrowserClockLayer } from '../clock'
import { fetchMusicSample, musicSampleManifest, preloadOnUnlock } from '../music-assets'
import type { PlayerSettingsV1 } from '../settings'

type AudioRuntimeInput = Parameters<typeof makeAudioRuntime>[0]

/**
 * One backend serves effects and music. Only the effects in `sampleManifest`
 * are preloaded on unlock; a track is fetched when its scene asks for it.
 */
export const makeHostAudioRuntime = (input: {
  readonly settings: PlayerSettingsV1
  readonly sampleManifest: ReadonlyMap<AudioSampleId, AudioSampleSource>
  readonly listener: AudioRuntimeInput['listener']
  readonly listenerForward: NonNullable<AudioRuntimeInput['listenerForward']>
}): { readonly audioBackend: WebAudioBackend; readonly audio: AudioRuntime } => {
  const { settings, sampleManifest } = input
  const audioBackend = Effect.runSync(makeWebAudioBackend({
    global: globalThis,
    initialMasterGain: settings.audioEnabled ? settings.masterVolume : AudioVolume(0),
    sampleManifest: new Map([...sampleManifest, ...musicSampleManifest]),
    loadSampleData: fetchMusicSample,
  }))
  const audio = Effect.runSync(makeAudioRuntime({
    backend: preloadOnUnlock(audioBackend, [...sampleManifest.keys()]),
    clockLayer: BrowserClockLayer,
    listener: input.listener,
    listenerForward: input.listenerForward,
    settings,
  }))
  return { audioBackend, audio }
}
