import type { MusicSceneInput } from '../apps/web/music-runtime'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { AudioHandleId, AudioSampleId, AudioSampleUrl, AudioVolume, makeWebAudioBackend, MUSIC_SCENES, type AudioSampleSource } from '@nerima-games/mc-audio'
import { MonotonicTimeSecs, PositionAxis, position } from '@nerima-games/mc-kernel'
import { INITIAL_TIME_STATE } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { MUSIC_VOLUME, setUpHostMusic } from '../apps/web/entrypoints/host-audio'
import { decodeHostMusicPlaylists, musicSampleManifest, preloadOnUnlock } from '../apps/web/music-assets'

const packageRoot = new URL('../node_modules/@nerima-games/mc-audio/', import.meta.url)

const playlists = () => {
  const decoded = decodeHostMusicPlaylists()
  if (Result.isFailure(decoded)) throw new Error(JSON.stringify(decoded.failure))
  return decoded.success
}

// mc-audio constructs this with `new`, which yields the returned object.
function FakeAudioContext() {
  return {
    state: 'running',
    currentTime: 0,
    destination: {},
    createGain: () => ({ gain: { value: 1 }, connect: () => undefined }),
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
    decodeAudioData: (data: ArrayBuffer) => Promise.resolve({ duration: data.byteLength }),
  }
}

const backendWith = (
  fetched: Array<string>,
  extra: ReadonlyMap<AudioSampleId, AudioSampleSource> = new Map(),
  context: () => object = FakeAudioContext,
) =>
  Effect.runSync(makeWebAudioBackend({
    global: { AudioContext: context } as never,
    sampleManifest: new Map([...musicSampleManifest, ...extra]),
    loadSampleData: (url) => {
      fetched.push(url)
      return Promise.resolve(new ArrayBuffer(1))
    },
  }))

const titleScene: MusicSceneInput = {
  title: true,
  dimension: 'overworld',
  time: INITIAL_TIME_STATE,
  playerPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
  underwater: false,
  combat: false,
  creative: false,
}

describe('host music assets', () => {
  it('registers every track the package manifest names, for all nine scenes', () => {
    const manifest = playlists()
    expect(Object.keys(manifest).sort()).toEqual([...MUSIC_SCENES].sort())
    const files = Object.values(manifest).flatMap((playlist) => (playlist?.tracks ?? []).map((track) => track.file))
    expect([...musicSampleManifest.keys()].sort()).toEqual(files.sort())
    expect([...musicSampleManifest.values()].filter((source) => 'preload' in source)).toEqual([])
  })

  it('ships the tracks the package checksums describe', async () => {
    const sums = await readFile(new URL('audio/SHA256SUMS', packageRoot), 'utf8')
    for (const file of musicSampleManifest.keys()) {
      const digest = createHash('sha256').update(await readFile(new URL(file, packageRoot))).digest('hex')
      expect(sums).toMatch(new RegExp(`^${digest} [ *](?:audio/)?${file.replace('audio/', '')}$`, 'mu'))
    }
  })

  it('preloads on unlock only the samples it is given, never a track', async () => {
    const fetched: Array<string> = []
    const effect = AudioSampleId('effect')
    const backend = backendWith(fetched, new Map([[effect, { kind: 'url', url: AudioSampleUrl('/effect.ogg') }]]))

    await Effect.runPromise(preloadOnUnlock(backend, [effect]).preloadSamples())

    expect(fetched).toEqual(['/effect.ogg'])
  })

  it('assembles the runtime that loads just the requested scene and plays it at music volume 1', async () => {
    const fetched: Array<string> = []
    const played: Array<number> = []
    const backend = backendWith(fetched)
    const setup = setUpHostMusic({
      ...backend,
      playMusic: (request) => Effect.sync(() => {
        played.push(request.gain)
        return { accepted: true as const, id: AudioHandleId(1) }
      }),
      isToneActive: () => Effect.succeed(true),
    }, () => {})
    if (setup._tag !== 'ready') throw new Error('music setup failed')
    Effect.runSync(backend.setMasterGain(AudioVolume(0.25)))
    let secs = 0
    await expect.poll(async () => {
      await Effect.runPromise(setup.music.update({
        nowSecs: MonotonicTimeSecs(secs++),
        scene: titleScene,
        musicEnabled: true,
        musicVolume: MUSIC_VOLUME,
        ambient: null,
      }))
      return played
    }).toEqual([1])
    expect(fetched).toEqual([musicSampleManifest.get(AudioSampleId('audio/music/title.ogg'))].map((source) => source?.kind === 'url' ? source.url : ''))
  })

  it('reports a track that downloads but cannot be decoded', async () => {
    const failures: Array<string> = []
    function UndecodableAudioContext() {
      return { ...FakeAudioContext(), decodeAudioData: () => Promise.reject(new Error('corrupt')) }
    }
    const setup = setUpHostMusic(backendWith([], new Map(), UndecodableAudioContext), (scene) => failures.push(scene))
    if (setup._tag !== 'ready') throw new Error('music setup failed')
    let secs = 0
    await expect.poll(async () => {
      await Effect.runPromise(setup.music.update({
        nowSecs: MonotonicTimeSecs(secs++),
        scene: titleScene,
        musicEnabled: true,
        musicVolume: MUSIC_VOLUME,
        ambient: null,
      }))
      return failures
    }).toEqual(['title'])
  })

  // The recording analysis fails on more than 5 s below -60 dBFS. The tracks
  // themselves hold no such stretch, so this covers the gaps between them.
  it('never leaves the package tracks silent for long while music is on', async () => {
    const STEP_SECS = 0.25
    const metadata = JSON.parse(await readFile(new URL('audio/music/metadata.json', packageRoot), 'utf8')) as {
      readonly scenes: Readonly<Record<string, { readonly durationSeconds: number }>>
    }
    let contextState = 'running'
    function SuspendableAudioContext() {
      return Object.defineProperty(FakeAudioContext(), 'state', { get: () => contextState })
    }
    const real = backendWith([], new Map(), SuspendableAudioContext)
    const tones = new Map<number, number>()
    let nowSecs = 0
    let started = 0
    const setup = setUpHostMusic({
      ...real,
      playMusic: (request) => Effect.sync(() => {
        const scene = /([a-z]+)\.ogg$/u.exec(request.soundId)?.[1] ?? ''
        started += 1
        tones.set(started, nowSecs + (metadata.scenes[scene]?.durationSeconds ?? 0))
        return { accepted: true as const, id: AudioHandleId(started) }
      }),
      isToneActive: (handle) => Effect.sync(() => (tones.get(handle.id) ?? 0) > nowSecs),
      stopTone: (handle, fadeOutSecs) => Effect.sync(() => { tones.set(handle.id, nowSecs + (fadeOutSecs ?? 0)) }),
    }, () => {})
    if (setup._tag !== 'ready') throw new Error('music setup failed')
    const { music } = setup

    let silentSecs = 0
    let longestSecs = 0
    const run = async (secs: number, scene: Partial<MusicSceneInput>, musicEnabled = true): Promise<void> => {
      for (const end = nowSecs + secs; nowSecs < end; nowSecs += STEP_SECS) {
        await Effect.runPromise(music.update({
          nowSecs: MonotonicTimeSecs(nowSecs),
          scene: { ...titleScene, title: false, ...scene },
          musicEnabled,
          musicVolume: MUSIC_VOLUME,
          ambient: null,
        }))
        // Track loads run beside the frame; give them the turn a real frame gap does.
        await new Promise((resolve) => setImmediate(resolve))
        const sounding = [...tones.values()].some((end) => end > nowSecs)
        silentSecs = sounding || !musicEnabled || contextState !== 'running' ? 0 : silentSecs + STEP_SECS
        longestSecs = Math.max(longestSecs, silentSecs)
      }
    }

    // Each span outlasts its track, so every scene also crosses a track end.
    const SPAN_SECS = 120
    await run(SPAN_SECS, { title: true })
    await run(SPAN_SECS, {})
    await run(SPAN_SECS, { time: { ticks: 0, dayLengthTicks: 24_000 } })
    await run(SPAN_SECS, { playerPosition: position(PositionAxis(0), PositionAxis(10), PositionAxis(0)) })
    await run(SPAN_SECS, { underwater: true })
    await run(SPAN_SECS, { dimension: 'nether' })
    await run(SPAN_SECS, { dimension: 'end' })
    await run(SPAN_SECS, { creative: true })
    // Pausing stops the music; so do turning audio off and a suspended context.
    Effect.runSync(music.stop)
    tones.clear()
    await run(10, {})
    await run(10, {}, false)
    await run(10, {})
    contextState = 'suspended'
    tones.clear()
    await run(10, {})
    contextState = 'running'
    await run(10, {})

    expect(started).toBeGreaterThan(8)
    expect(longestSecs).toBeLessThanOrEqual(0.5)
  })
})
