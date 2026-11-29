import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect } from 'effect'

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
import { createSettingsView, PLAYER_SETTINGS_LOAD_FAILURE_MESSAGE, type SettingsView } from '../settings-view'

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
  readonly settingsWrites: SettingsWriteQueue
  readonly runStorage: PlatformAdapters['runStorage']
  readonly storageContext: PlatformAdapters['storageContext']
  readonly audio: Pick<PlatformAdapters['audio'], 'configure'>
  readonly inputApi: Pick<InputServiceApi, 'rebind'>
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
  const applyPlayerSettings = (settings: PlayerSettingsV1): void => {
    applyBindings(context.inputApi, settings.bindings)
    context.renderOnboarding()
    context.audio.configure(settings)
  }
  const settingsView: SettingsView = createSettingsView(context.document, context.settingsRoot, {
    onChange: (next) => {
      context.setPlayerSettingsWrites(queuePlayerSettingsWrite(context.getPlayerSettingsWrites(), next))
      applyPlayerSettings(next)
      context.document.body.setAttribute('data-player-settings-persistence', 'dirty')
      context.getPauseMenu().clearError()
      settingsView.clearPersistenceError()
      settingsView.reportPersistenceSaving()
      enqueueSettingsWrite(
        context.settingsWrites,
        () => context.runStorage(Effect.provide(savePlayerSettings(next), context.storageContext)),
        () => {
          const settled = playerSettingsWriteSucceeded(context.getPlayerSettingsWrites(), next)
          context.setPlayerSettingsWrites(settled.writes)
          settingsView.reportStoredRecordReplaced()
          if (settled.latest) {
            context.document.body.setAttribute('data-player-settings-persistence', 'saved')
            context.getPauseMenu().clearError()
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
          context.getPauseMenu().reportError(message)
          settingsView.reportPersistenceError(message)
          console.error('[mc-compose] player settings persistence failed', error)
        },
      )
    },
    onClose: () => {
      context.getPauseMenu().closeSettings()
    },
  })
  return settingsView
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

export const reportHostSettingsLoadFailure = (
  settingsView: Pick<SettingsView, 'reportLoadFailure'>,
  pauseMenu: Pick<SettingsPauseMenu, 'reportError'>,
  failure: unknown | undefined,
): void => {
  if (failure !== undefined) reportPlayerSettingsLoadFailure(settingsView, pauseMenu, failure)
}
