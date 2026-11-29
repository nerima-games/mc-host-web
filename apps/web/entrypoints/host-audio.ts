import type { HostBootFailure } from './host-boot'
import { AngleRadians, type MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { makeTimeService } from '@nerima-games/mc-sim'
import {
  AudioBackendPort,
  AudioVolume,
  decodeMusicScenePlaylistManifest,
  MinecraftSoundNamespace,
  parseMinecraftSoundsJson,
} from '@nerima-games/mc-audio'
import { Effect, Result } from 'effect'

import { horizontalListenerForward } from '../audio-runtime'
import { makeMusicRuntime, type MusicFrameResult, type MusicRuntime } from '../music-runtime'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import type { PlatformAdapters } from '../platform-adapters'

type TimeService = Effect.Success<ReturnType<typeof makeTimeService>>

export type HostMusicSetup =
  | { readonly _tag: 'ready'; readonly music: MusicRuntime }
  | { readonly _tag: 'failed'; readonly failure: unknown }

// mc-audio ships no production music playlist or ambient sound definition.
// Until the host has those assets, the empty manifest and registry keep
// music and ambient silent: mc-audio plays nothing for a scene without a
// playlist and substitutes no default track.
//
// Built on the same backend instance as `audio`, whose master gain already
// applies masterVolume. MUSIC_VOLUME is the music-only level, which no
// setting controls yet; passing masterVolume there would apply it twice.
export const setUpHostMusic = (audioBackend: PlatformAdapters['audioBackend']): HostMusicSetup => {
  const musicAssets = Result.all({
    scenePlaylists: decodeMusicScenePlaylistManifest({}),
    ambientRegistry: parseMinecraftSoundsJson({}, { namespace: MinecraftSoundNamespace('minecraft') }),
  })
  if (Result.isFailure(musicAssets)) return { _tag: 'failed', failure: musicAssets.failure }
  const music = Effect.runSync(Effect.provideService(
    makeMusicRuntime({ ...musicAssets.success, randomSource: Math.random }),
    AudioBackendPort,
    audioBackend,
  ))
  return { _tag: 'ready', music }
}

export const initializeHostMusic = (
  audioBackend: PlatformAdapters['audioBackend'],
  failBoot: HostBootFailure,
): MusicRuntime | undefined => {
  const setup = setUpHostMusic(audioBackend)
  if (setup._tag === 'failed') {
    failBoot('music asset decoding failed', setup.failure)
    return undefined
  }
  return setup.music
}

const MUSIC_VOLUME = AudioVolume(1)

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
    return yield* context.music.update({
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
  })

export const closeHostAudio = (music: MusicRuntime, audio: PlatformAdapters['audio']): void => {
  Effect.runSync(music.stop)
  audio.close()
}
