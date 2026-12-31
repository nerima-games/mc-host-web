import { AudioVolume, makeWebAudioBackend } from '@nerima-games/mc-audio'
import { PositionAxis, position } from '@nerima-games/mc-kernel'
import { INITIAL_TIME_STATE } from '@nerima-games/mc-sim'
import { Effect } from 'effect'

import { browserClock } from '../clock'
import { MUSIC_VOLUME, presentHostMusic, setUpHostMusic } from './host-audio'
import { fetchMusicSample, musicSampleManifest, MUSIC_CREDITS_URL, MUSIC_LICENSE_URL } from '../music-assets'
import { reportMusicLoadFailure } from '../music-load-failure'
import type { PlayerSettingsV1 } from '../settings'

// One mc-sim game tick.
const UPDATE_INTERVAL_MS = 50

const appendCredits = (document: Document, parent: HTMLElement): (() => void) => {
  const credits = document.createElement('p')
  credits.className = 'title-credits'
  for (const [label, href] of [['Music credits', MUSIC_CREDITS_URL], ['Music license', MUSIC_LICENSE_URL]] as const) {
    const link = document.createElement('a')
    link.href = href
    link.target = '_blank'
    link.rel = 'noreferrer'
    link.textContent = label
    credits.append(link)
  }
  parent.append(credits)
  return () => credits.remove()
}

export const startTitleMusic = (context: {
  readonly document: Document
  readonly window: Window
  readonly parent: HTMLElement
  readonly readSettings: () => Pick<PlayerSettingsV1, 'audioEnabled' | 'masterVolume'>
}): (() => Promise<void>) => {
  const { document, window, readSettings } = context
  const removeCredits = appendCredits(document, context.parent)
  const backend = Effect.runSync(makeWebAudioBackend({
    global: globalThis,
    initialMasterGain: AudioVolume(0),
    sampleManifest: musicSampleManifest,
    loadSampleData: fetchMusicSample,
  }))
  const setup = setUpHostMusic(backend, (scene, files) => reportMusicLoadFailure(document, scene, files))
  if (setup._tag === 'failed') {
    console.error('[mc-compose] music asset decoding failed', setup.failure)
    let closing: Promise<void> | undefined
    return () => {
      removeCredits()
      closing ??= Effect.runPromise(backend.dispose)
      return closing
    }
  }
  const { music } = setup
  // Browsers start audio only from a user gesture, and a touch counts on
  // `pointerup`, not on `pointerdown`.
  const unlock = (event: Event): void => {
    if (event.isTrusted) void Effect.runPromise(backend.unlock)
  }
  document.addEventListener('pointerdown', unlock, true)
  document.addEventListener('pointerup', unlock, true)
  document.addEventListener('keydown', unlock, true)
  const update = Effect.suspend(() => {
    const { audioEnabled, masterVolume } = readSettings()
    return backend.setMasterGain(audioEnabled ? masterVolume : AudioVolume(0)).pipe(
      Effect.andThen(Effect.flatMap(browserClock.monotonicSecs, (nowSecs) => music.update({
        nowSecs,
        // Only `title` decides the scene; the other fields are never read.
        scene: {
          title: true,
          dimension: 'overworld',
          time: INITIAL_TIME_STATE,
          playerPosition: position(PositionAxis(0), PositionAxis(0), PositionAxis(0)),
          underwater: false,
          combat: false,
          creative: false,
        },
        musicEnabled: audioEnabled,
        musicVolume: MUSIC_VOLUME,
        ambient: null,
      }))),
      Effect.map((result) => presentHostMusic(document.body, result)),
    )
  })
  const interval = window.setInterval(() => { Effect.runSync(update) }, UPDATE_INTERVAL_MS)
  let closing: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    if (closing !== undefined) return closing
    window.clearInterval(interval)
    window.removeEventListener('pagehide', handlePageHide)
    document.removeEventListener('pointerdown', unlock, true)
    document.removeEventListener('pointerup', unlock, true)
    document.removeEventListener('keydown', unlock, true)
    Effect.runSync(music.stop)
    removeCredits()
    closing = Effect.runPromise(backend.dispose)
    return closing
  }
  // A page kept in the back/forward cache resumes its timers, so it only stops.
  const handlePageHide = (event: PageTransitionEvent): void => {
    if (event.persisted) Effect.runSync(music.stop)
    else void dispose()
  }
  window.addEventListener('pagehide', handlePageHide)
  return dispose
}
