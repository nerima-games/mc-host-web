/// <reference types="vite/client" />
import {
  AudioSampleId,
  AudioSampleUrl,
  decodeMusicScenePlaylistManifest,
  type AudioSampleSource,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import type { Result } from 'effect'

import manifestText from '../../node_modules/@nerima-games/mc-audio/audio/music/manifest.json?raw'
import creditsUrl from '../../node_modules/@nerima-games/mc-audio/audio/CREDITS.md?url&no-inline'
import licenseUrl from '../../node_modules/@nerima-games/mc-audio/LICENSE?url&no-inline'

const PACKAGE_ROOT = '../../node_modules/@nerima-games/mc-audio/'

// The tracks are emitted from the installed package, so the build never holds a
// second copy of them. `no-inline` keeps every asset a fetchable URL under the
// configured base path.
const trackUrls: Readonly<Record<string, string>> = import.meta.glob<string>(
  '../../node_modules/@nerima-games/mc-audio/audio/music/*.ogg',
  { eager: true, query: '?url&no-inline', import: 'default' },
)

export const MUSIC_CREDITS_URL: string = creditsUrl
export const MUSIC_LICENSE_URL: string = licenseUrl

export const decodeHostMusicPlaylists = (): Result.Result<
  Result.Result.Success<ReturnType<typeof decodeMusicScenePlaylistManifest>>,
  unknown
> => decodeMusicScenePlaylistManifest(JSON.parse(manifestText))

/**
 * Keyed by the package-relative path the manifest names. No entry sets
 * `preload`, so a track is fetched only when its scene asks for it.
 */
export const musicSampleManifest: ReadonlyMap<AudioSampleId, AudioSampleSource> = new Map(
  Object.entries(trackUrls).map(([path, url]) => [
    AudioSampleId(path.slice(PACKAGE_ROOT.length)),
    { kind: 'url', url: AudioSampleUrl(url) },
  ]),
)

/** Dispatched on `window` when a file this build names is no longer served. */
export const ASSET_MISSING_EVENT = 'mc-compose:asset-missing'

export const fetchMusicSample = async (url: string, signal: AbortSignal): Promise<ArrayBuffer> => {
  const response = await fetch(url, { signal })
  if (response.status === 404) globalThis.dispatchEvent(new Event(ASSET_MISSING_EVENT))
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`)
  return response.arrayBuffer()
}

/**
 * mc-audio's runtime preloads every registered sample on unlock. This narrows
 * that call to the given samples, so music stays on demand.
 */
export const preloadOnUnlock = (
  backend: WebAudioBackend,
  sampleIds: ReadonlyArray<AudioSampleId>,
): WebAudioBackend => ({
  ...backend,
  preloadSamples: (requested) => backend.preloadSamples(requested ?? sampleIds),
})
