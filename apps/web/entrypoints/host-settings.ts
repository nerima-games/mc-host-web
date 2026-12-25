import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect, Option } from 'effect'

import type { PlatformAdapters, SettingsWriteQueue } from '../platform-adapters'
import {
  DEFAULT_PLAYER_SETTINGS,
  PLAYER_BINDING_ACTIONS,
  playerSettingsWriteFailed,
  playerSettingsWriteSucceeded,
  queuePlayerSettingsWrite,
  savePlayerSettings,
  type PlayerSettingsV1,
  type PlayerSettingsWrites,
} from '../settings'
import { applyDisplaySettings, createSettingsView, PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE, resolveMotion, type SettingsView } from '../settings-view'

export const enqueueSettingsWrite = (
  queue: SettingsWriteQueue,
  write: () => Promise<void>,
  onSuccess: () => void,
  onFailure: (error: unknown) => void,
): void => {
  queue.tail = queue.tail
    .then(write)
    .then(() => {
      queue.failure = undefined
      onSuccess()
    })
    .catch((error: unknown) => {
      queue.failure = { error }
      onFailure(error)
    })
}

export const drainSettingsWrites = async (queue: SettingsWriteQueue): Promise<void> => {
  await queue.tail
  if (queue.failure !== undefined) throw queue.failure.error
}

/**
 * Drains the queue, first writing the applied settings again when the last write
 * failed: a failed write fails every drain until another one succeeds, and its
 * change was already rolled back.
 */
export const retrySettingsWrites = async (
  context: Pick<HostSettingsContext, 'settingsWrites' | 'runStorage' | 'storageContext' | 'getPlayerSettingsWrites'>,
): Promise<void> => {
  const { settingsWrites } = context
  await settingsWrites.tail
  if (settingsWrites.failure !== undefined) {
    enqueueSettingsWrite(
      settingsWrites,
      () => context.runStorage(Effect.provide(savePlayerSettings(context.getPlayerSettingsWrites().applied), context.storageContext)),
      () => {},
      (error) => { console.error('[mc-compose] player settings persistence failed', error) },
    )
  }
  await drainSettingsWrites(settingsWrites)
}

export const applyBindings = (
  inputApi: Pick<InputServiceApi, 'rebind'>,
  bindings: PlayerSettingsV1['bindings'],
): void => {
  for (const action of PLAYER_BINDING_ACTIONS) {
    Effect.runSync(inputApi.rebind(action, `PlayerSettingsTemporary:${action}`))
  }
  for (const action of PLAYER_BINDING_ACTIONS) {
    const code = bindings[action] ?? DEFAULT_PLAYER_SETTINGS.bindings[action]
    if (code === undefined) throw new Error(`Missing default binding for ${action}`)
    Effect.runSync(inputApi.rebind(action, code))
  }
}

export type SettingsPauseMenu = {
  readonly closeSettings: () => void
  readonly reportError: (message: string) => void
  readonly clearError: () => void
}

export type HostSettingsContext = {
  readonly document: Document
  readonly settingsRoot: HTMLElement
  readonly shouldRender?: (() => boolean) | undefined
  readonly settingsWrites: SettingsWriteQueue
  readonly runStorage: PlatformAdapters['runStorage']
  readonly storageContext: PlatformAdapters['storageContext']
  readonly audio: Pick<PlatformAdapters['audio'], 'configure'>
  readonly inputApi: Pick<InputServiceApi, 'rebind'>
  readonly setMotion: (motion: 'full' | 'reduced') => void
  readonly applyGraphics: (settings: PlayerSettingsV1) => void
  readonly getPlayerSettingsWrites: () => PlayerSettingsWrites
  readonly setPlayerSettingsWrites: (writes: PlayerSettingsWrites) => void
  readonly renderOnboarding: () => void
  // The pause menu is installed from the view this returns, so it is read
  // lazily, at the first settings change.
  readonly getPauseMenu: () => SettingsPauseMenu
}

/**
 * Builds the settings dialog. A change applies at once, then is written
 * through the settings write queue; the write result settles the dialog's
 * persistence state and, for the newest write, the pause menu error line.
 */
export const installHostSettings = (context: HostSettingsContext): SettingsView => {
  let pendingOnboarding = false
  let pendingPauseError: string | null | undefined
  const updatePauseError = (message: string | null): void => {
    if (context.shouldRender?.() === false) {
      pendingPauseError = message
      return
    }
    if (message === null) context.getPauseMenu().clearError()
    else context.getPauseMenu().reportError(message)
  }
  const applyPlayerSettings = (settings: PlayerSettingsV1): void => {
    applyDisplaySettings(context.document, settings)
    context.setMotion(resolveMotion(context.document, settings.reducedMotion))
    context.applyGraphics(settings)
    applyBindings(context.inputApi, settings.bindings)
    if (context.shouldRender?.() === false) pendingOnboarding = true
    else context.renderOnboarding()
    context.audio.configure(settings)
  }
  const settingsView: SettingsView = createSettingsView(context.document, context.settingsRoot, {
    shouldRender: context.shouldRender,
    onChange: (next) => {
      context.setPlayerSettingsWrites(queuePlayerSettingsWrite(context.getPlayerSettingsWrites(), next))
      applyPlayerSettings(next)
      context.document.body.setAttribute('data-player-settings-persistence', 'dirty')
      updatePauseError(null)
      settingsView.clearPersistenceError()
      enqueueSettingsWrite(
        context.settingsWrites,
        () => context.runStorage(Effect.provide(savePlayerSettings(next), context.storageContext)),
        () => {
          const settled = playerSettingsWriteSucceeded(context.getPlayerSettingsWrites(), next)
          context.setPlayerSettingsWrites(settled.writes)
          settingsView.reportStoredRecordReplaced()
          if (settled.latest) {
            context.document.body.setAttribute('data-player-settings-persistence', 'saved')
            updatePauseError(null)
            settingsView.reportPersistenceSaved()
          }
        },
        (error) => {
          const settled = playerSettingsWriteFailed(context.getPlayerSettingsWrites(), next)
          context.setPlayerSettingsWrites(settled.writes)
          if (settled.latest) {
            applyPlayerSettings(settled.writes.applied)
            settingsView.replaceSettings(settled.writes.applied)
          }
          context.document.body.setAttribute('data-player-settings-persistence', 'error')
          const message = 'Settings could not be saved.'
          updatePauseError(message)
          settingsView.reportPersistenceError(message)
          console.error('[mc-compose] player settings persistence failed', error)
        },
      )
    },
    onClose: () => {
      context.getPauseMenu().closeSettings()
    },
  })
  applyDisplaySettings(context.document, context.getPlayerSettingsWrites().applied)
  const motionQuery = context.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')
  const onMotionChange = (): void => {
    context.setMotion(resolveMotion(context.document, context.getPlayerSettingsWrites().applied.reducedMotion))
  }
  motionQuery?.addEventListener('change', onMotionChange)
  return {
    ...settingsView,
    dispose: () => {
      motionQuery?.removeEventListener('change', onMotionChange)
      settingsView.dispose()
    },
    refreshPersistence: () => {
      settingsView.refreshPersistence()
      if (pendingOnboarding) { pendingOnboarding = false; context.renderOnboarding() }
      if (pendingPauseError !== undefined) {
        const message = pendingPauseError
        pendingPauseError = undefined
        updatePauseError(message)
      }
    },
  }
}

/**
 * The session runs with the defaults, and the next change replaces the
 * unreadable record. The settings dialog repeats the warning on every open
 * until that replacement is saved.
 */
export const reportPlayerSettingsLoadFailure = (
  settingsView: Pick<SettingsView, 'reportLoadFailure'>,
  pauseMenu: Pick<SettingsPauseMenu, 'reportError'>,
  failure: unknown,
): void => {
  settingsView.reportLoadFailure()
  pauseMenu.reportError(PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE)
  document.body.setAttribute('data-player-settings-persistence', 'error')
  console.error('[mc-compose] player settings could not be read', failure)
}

// The boot notices share the pause menu's one error line, so they are written together.
export const reportHostBootNotices = (
  settingsView: Pick<SettingsView, 'reportLoadFailure'>,
  pauseMenu: Pick<SettingsPauseMenu, 'reportError'>,
  settingsFailure: unknown | undefined,
  sessionNotice: Option.Option<string>,
  recipeNotice: Option.Option<string>,
): void => {
  const notices: Array<string> = []
  if (settingsFailure !== undefined) {
    reportPlayerSettingsLoadFailure(settingsView, pauseMenu, settingsFailure)
    notices.push(PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE)
  }
  if (Option.isSome(sessionNotice)) {
    document.body.setAttribute('data-session-source', 'checkpoint')
    notices.push(sessionNotice.value)
  }
  if (Option.isSome(recipeNotice)) notices.push(recipeNotice.value)
  if (notices.length > 0) pauseMenu.reportError(notices.join(' '))
}
