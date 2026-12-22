import {
  AudioSampleId,
  AudioTick,
  makeMinecraftAmbientSoundsPlayer,
  makeMinecraftMusicPlayer,
  MINECRAFT_MUSIC_STARTING_DELAY_TICKS,
  musicScenePlaylistRegistry,
  resolveMusicEnvironment,
  type AudioBackendPort,
  type AudioVolume,
  type MinecraftAmbientSoundsDefinition,
  type MinecraftAmbientSoundsPlaybackError,
  type MinecraftMusicPlaybackError,
  type MinecraftMusicTickResult,
  type MinecraftSoundRegistry,
  type MinecraftSoundResourceId,
  type MusicScene,
  type MusicScenePlaylistManifest,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import { type Dimension, type MonotonicTimeSecs, type Position } from '@nerima-games/mc-kernel'
import { isNight, type TimeState } from '@nerima-games/mc-sim'
import { type Brand, Effect, Result } from 'effect'

const GAME_TICKS_PER_SECOND = 20

// A hidden tab resumes after a long gap; replaying thousands of planner ticks
// would only fast-forward silence and delays, so at most this many run per update.
export const MAX_CATCH_UP_TICKS = 20

export type MusicSceneInput = {
  readonly title: boolean
  readonly dimension: Dimension
  readonly time: TimeState
  readonly playerPosition: Position
  readonly underwater: boolean
  readonly combat: boolean
  readonly creative: boolean
}

// mc-audio 0.6.0 has no scene-from-game-state function, so only the priority
// between scenes lives here; day/night/cave (including the underground Y
// threshold) is mc-audio's resolveMusicEnvironment and night is mc-sim's isNight.
export const resolveMusicScene = (input: MusicSceneInput): MusicScene => {
  if (input.title) return 'title'
  if (input.dimension === 'nether') return 'nether'
  if (input.dimension === 'end') return 'end'
  if (input.combat) return 'combat'
  if (input.underwater) return 'underwater'
  if (input.creative) return 'creative'
  return resolveMusicEnvironment({ playerPosition: input.playerPosition, isNight: isNight(input.time) })
}

export type MusicTrackState = 'pending' | 'ready' | 'failed'

export type MusicTrackLoader = {
  /** Never waits for the network: the first call for a scene starts its load. */
  readonly state: (scene: MusicScene) => Effect.Effect<MusicTrackState>
}

/**
 * A frame awaits the music update, and mc-audio's `playMusic` waits for an
 * uncached sample, so tracks are loaded beside the frame and played only once
 * cached. Each scene is loaded at most once per page; a failure stays failed
 * until reload and is reported once.
 */
export const makeMusicTrackLoader = (input: {
  readonly backend: Pick<WebAudioBackend, 'availability' | 'preloadSamples'>
  readonly scenePlaylists: MusicScenePlaylistManifest
  readonly onFailure: (scene: MusicScene, files: ReadonlyArray<string>) => void
}): MusicTrackLoader => {
  const states = new Map<MusicScene, MusicTrackState>()
  return {
    state: (scene) =>
      Effect.gen(function* () {
        const known = states.get(scene)
        if (known !== undefined) return known
        const playlist = input.scenePlaylists[scene]
        // mc-audio plays nothing for a scene without a playlist.
        if (playlist === undefined) return 'ready'
        // Before the first user gesture nothing can play, so nothing is fetched.
        if ((yield* input.backend.availability) !== 'ready') return 'pending'
        states.set(scene, 'pending')
        const files = playlist.tracks.map((track) => track.file)
        yield* Effect.forkDetach(Effect.map(
          input.backend.preloadSamples(files.map((file) => AudioSampleId(file))),
          (summary) => {
            if (summary.failed === 0) {
              states.set(scene, 'ready')
              return
            }
            states.set(scene, 'failed')
            input.onFailure(scene, files)
          },
        ))
        return 'pending'
      }),
  }
}

export type MusicAmbientInput = {
  readonly definition: MinecraftAmbientSoundsDefinition
  readonly listener: Position
  readonly moodPosition?: Position
  readonly enabled: boolean
  readonly volume: AudioVolume
}

export type MusicFrameInput = {
  readonly nowSecs: MonotonicTimeSecs
  readonly scene: MusicSceneInput
  readonly musicEnabled: boolean
  readonly musicVolume: AudioVolume
  /** null: no ambient this frame, so the ambient player runs disabled. */
  readonly ambient: MusicAmbientInput | null
}

export type MusicFrameResult = {
  readonly scene: MusicScene
  readonly ticks: number
  readonly music: ReadonlyArray<MinecraftMusicTickResult>
  readonly ambientPlayed: ReadonlyArray<MinecraftSoundResourceId>
}

// MonotonicTimeSecs does not enforce monotonicity across calls, and a finite
// seconds value can still overflow the tick index; both are reported, not clamped.
export type MusicClockError =
  | {
    readonly _tag: 'MusicClockError'
    readonly reason: 'clock-regressed'
    readonly nowSecs: MonotonicTimeSecs
    readonly lastTickIndex: number
  }
  | {
    readonly _tag: 'MusicClockError'
    readonly reason: 'invalid-tick'
    readonly nowSecs: MonotonicTimeSecs
    readonly cause: Brand.BrandError
  }

export type MusicRuntimeError =
  | MinecraftMusicPlaybackError
  | MinecraftAmbientSoundsPlaybackError
  | MusicClockError

export type MusicRuntime = {
  readonly update: (frame: MusicFrameInput) => Effect.Effect<MusicFrameResult, MusicRuntimeError>
  readonly stop: Effect.Effect<void>
}

export const makeMusicRuntime = (input: {
  readonly scenePlaylists: MusicScenePlaylistManifest
  readonly ambientRegistry: MinecraftSoundRegistry
  readonly randomSource: () => unknown
  readonly tracks: MusicTrackLoader
}): Effect.Effect<MusicRuntime, never, AudioBackendPort> =>
  Effect.gen(function* () {
    const music = yield* makeMinecraftMusicPlayer(
      musicScenePlaylistRegistry(input.scenePlaylists),
      input.randomSource,
    )
    const ambient = yield* makeMinecraftAmbientSoundsPlayer(input.ambientRegistry, input.randomSource)
    let lastTickIndex: number | null = null
    // The scene whose track may sound. It trails the requested scene while that
    // scene's track loads, so the previous track plays on and then crossfades.
    let audible: MusicScene | null = null

    const update = (frame: MusicFrameInput): Effect.Effect<MusicFrameResult, MusicRuntimeError> =>
      Effect.gen(function* () {
        const scene = resolveMusicScene(frame.scene)
        const index = Math.floor(frame.nowSecs * GAME_TICKS_PER_SECOND)
        if (lastTickIndex !== null && index < lastTickIndex) {
          return yield* Effect.fail<MusicClockError>({
            _tag: 'MusicClockError',
            reason: 'clock-regressed',
            nowSecs: frame.nowSecs,
            lastTickIndex,
          })
        }
        if (frame.musicEnabled) {
          const state = yield* input.tracks.state(scene)
          if (state === 'ready') audible = scene
          else if (state === 'failed') audible = null
        } else {
          audible = null
        }
        const ticks = lastTickIndex === null ? 1 : Math.min(index - lastTickIndex, MAX_CATCH_UP_TICKS)
        const musicResults: Array<MinecraftMusicTickResult> = []
        const ambientPlayed: Array<MinecraftSoundResourceId> = []
        for (let tickIndex = index - ticks + 1; tickIndex <= index; tickIndex += 1) {
          const tick = AudioTick.result(tickIndex)
          if (Result.isFailure(tick)) {
            return yield* Effect.fail<MusicClockError>({
              _tag: 'MusicClockError',
              reason: 'invalid-tick',
              nowSecs: frame.nowSecs,
              cause: tick.failure,
            })
          }
          // The index is consumed before playback so a failed tick is not
          // replayed by the next update.
          lastTickIndex = tickIndex
          const musicTick = music.tick({
            scene: audible ?? scene,
            // An empty manifest makes the player stop instead of playing an
            // uncached track.
            scenePlaylists: audible === null ? {} : input.scenePlaylists,
            context: { creative: frame.scene.creative, underwater: frame.scene.underwater },
            enabled: frame.musicEnabled,
            musicVolume: frame.musicVolume,
          })
          let result = yield* musicTick
          // After every reset (first start, stop, disable, locked backend) the
          // player idles for 5 s, which is audible silence. A wait longer than
          // the playlist asks for is that idle, so it is spent at once.
          const longestGap = audible === null ? undefined : input.scenePlaylists[audible]?.maximumSilenceTicks
          for (
            let skipped = 0;
            longestGap !== undefined && result.soundId === null && result.plan.state.nextSongDelayTicks > longestGap
            && skipped < MINECRAFT_MUSIC_STARTING_DELAY_TICKS;
            skipped += 1
          ) result = yield* musicTick
          musicResults.push(result)
          const played = yield* frame.ambient === null
            ? ambient.tick({ tick: tick.success, enabled: false, listener: frame.scene.playerPosition })
            : ambient.tick({
              tick: tick.success,
              enabled: frame.ambient.enabled,
              definition: frame.ambient.definition,
              listener: frame.ambient.listener,
              ambientVolume: frame.ambient.volume,
              ...(frame.ambient.moodPosition === undefined ? {} : { moodPosition: frame.ambient.moodPosition }),
            })
          ambientPlayed.push(...played.playedSoundIds)
        }
        return { scene, ticks, music: musicResults, ambientPlayed }
      })

    return {
      update,
      stop: Effect.suspend(() => {
        audible = null
        return Effect.asVoid(Effect.all([music.stop, ambient.stop]))
      }),
    }
  })
