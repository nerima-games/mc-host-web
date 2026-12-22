import type { MusicScene } from '@nerima-games/mc-audio'

/** A silent scene looks like a quiet game, so a failed track is put on screen. */
export const reportMusicLoadFailure = (document: Document, scene: MusicScene, files: ReadonlyArray<string>): void => {
  console.error(`[mc-compose] music for the ${scene} scene could not be loaded`, files)
  const notice = document.createElement('div')
  notice.setAttribute('role', 'status')
  notice.setAttribute('data-music-load-failure', scene)
  notice.setAttribute('style', 'position:fixed;left:8px;bottom:8px;z-index:100;padding:4px 8px;background:#400;color:#fff;pointer-events:none')
  notice.textContent = `Music unavailable: ${scene}`
  document.body.append(notice)
}
