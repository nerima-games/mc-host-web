import type { HostBootFailure } from './host-boot'
import { AngleRadians, type MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { makeTimeService } from '@nerima-games/mc-sim'
import {
  AudioBackendPort,
  AudioVolume,
  MinecraftSoundNamespace,
  parseMinecraftSoundsJson,
  type MusicScene,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import { Effect, Result } from 'effect'

import { horizontalListenerForward } from '../audio-runtime'
import { decodeHostMusicPlaylists } from '../music-assets'
import { reportMusicLoadFailure } from '../music-load-failure'
import { makeMusicRuntime, makeMusicTrackLoader, type MusicFrameResult, type MusicRuntime } from '../music-runtime'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import type { PlatformAdapters } from '../platform-adapters'

type TimeService = Effect.Success<ReturnType<typeof makeTimeService>>

export type HostMusicSetup =
  | { readonly _tag: 'ready'; readonly music: MusicRuntime }
  | { readonly _tag: 'failed'; readonly failure: unknown }

// The title page and the game session both assemble their music here, on a
// backend whose sample manifest holds `musicSampleManifest`. mc-audio ships no
// ambient sound definition, so the empty registry keeps ambient silent.
//
// The backend's master gain already applies masterVolume. MUSIC_VOLUME is the
// music-only level, which no setting controls yet; passing masterVolume there
// would apply it twice.
export const setUpHostMusic = (
  audioBackend: WebAudioBackend,
  onLoadFailure: (scene: MusicScene, files: ReadonlyArray<string>) => void,
): HostMusicSetup => {
  const musicAssets = Result.all({
    scenePlaylists: decodeHostMusicPlaylists(),
    ambientRegistry: parseMinecraftSoundsJson({}, { namespace: MinecraftSoundNamespace('minecraft') }),
  })
  if (Result.isFailure(musicAssets)) return { _tag: 'failed', failure: musicAssets.failure }
  const tracks = makeMusicTrackLoader({
    backend: audioBackend,
    scenePlaylists: musicAssets.success.scenePlaylists,
    onFailure: onLoadFailure,
  })
  const music = Effect.runSync(Effect.provideService(
    makeMusicRuntime({ ...musicAssets.success, randomSource: Math.random, tracks }),
    AudioBackendPort,
    audioBackend,
  ))
  return { _tag: 'ready', music }
}

export const initializeHostMusic = (
  audioBackend: PlatformAdapters['audioBackend'],
  failBoot: HostBootFailure,
): MusicRuntime | undefined => {
  const setup = setUpHostMusic(audioBackend, (scene, files) => reportMusicLoadFailure(document, scene, files))
  if (setup._tag === 'failed') {
    failBoot('music asset decoding failed', setup.failure)
    return undefined
  }
  return setup.music
}

export const MUSIC_VOLUME: AudioVolume = AudioVolume(1)

/** Exposes the requested scene and the sounding track to the browser suite. */
export const presentHostMusic = (body: Pick<HTMLElement, 'setAttribute'>, result: MusicFrameResult): void => {
  const played = result.music.at(-1)
  if (played === undefined) return
  body.setAttribute('data-music-scene', result.scene)
  body.setAttribute('data-music-track', played.soundId ?? '')
}

/**
 * Points the audio runtime's listener at the player. The listener reads the
 * pose lazily, so the closures installed here follow the player after
 * respawns and dimension changes.
 */
export const installHostAudioListener = (
  adapters: Pick<PlatformAdapters, 'setReadAudioListener' | 'setReadAudioListenerForward'>,
  playerApi: Pick<OwnerBackedPlayer, 'pose'>,
): void => {
  adapters.setReadAudioListener(() => Effect.runSync(playerApi.pose).feetPosition)
  // The player's yaw is always finite: makeGeneratedWorld rejects a non-finite
  // spawn yaw, and mx-gameplay's player rejects one in `look` and `restore`
  // (saved poses), while `moveTo`, `setDimension` and `reset` keep or zero it.
  // A failure here is a broken invariant, not a recoverable input.
  adapters.setReadAudioListenerForward(() => horizontalListenerForward(
    Result.getOrThrow(AngleRadians.result(Effect.runSync(playerApi.pose).yawRadians)),
  ))
}

export type HostMusicFrameContext = {
  readonly music: MusicRuntime
  readonly playerApi: Pick<OwnerBackedPlayer, 'dimension' | 'pose'>
  readonly time: Pick<TimeService, 'snapshot'>
  readonly isUnderwater: () => boolean
  readonly isCreativeMode: boolean
  readonly isMusicEnabled: () => boolean
}

export type HostMusicFrameError =
  | Effect.Error<ReturnType<MusicRuntime['update']>>
  | Effect.Error<OwnerBackedPlayer['dimension']>
  | Effect.Error<OwnerBackedPlayer['pose']>
  | Effect.Error<TimeService['snapshot']>

/** Runs once per presented frame, after the frame presentation step. */
export const updateHostMusic = (
  context: HostMusicFrameContext,
  nowSecs: MonotonicTimeSecs,
): Effect.Effect<MusicFrameResult, HostMusicFrameError> =>
  Effect.gen(function* () {
    const result = yield* context.music.update({
      nowSecs,
      scene: {
        title: false,
        dimension: yield* context.playerApi.dimension,
        time: yield* context.time.snapshot,
        playerPosition: (yield* context.playerApi.pose).feetPosition,
        underwater: context.isUnderwater(),
        // The host has no combat signal yet, so combat music never starts.
        combat: false,
        creative: context.isCreativeMode,
      },
      musicEnabled: context.isMusicEnabled(),
      musicVolume: MUSIC_VOLUME,
      ambient: null,
    })
    presentHostMusic(document.body, result)
    return result
  })

export const closeHostAudio = (music: MusicRuntime, audio: PlatformAdapters['audio']): void => {
  Effect.runSync(music.stop)
  audio.close()
}
