import {
  createCreateWorldView,
  createMainMenuTitleView,
  createWorldListView,
  type CreateWorldRequest,
  type UiLanguage,
  type WorldListItem,
} from '@nerima-games/mx-ui'

import { isServerSessionId } from '../session-navigation'
import { createHostJoin, type HostJoinContext } from './host-join'

export type TitleScreen = 'S01' | 'S02' | 'S03' | 'S15'

export type HostTitleScreensContext = Omit<HostJoinContext, 'back'> & {
  readonly worlds: () => ReadonlyArray<WorldListItem>
  readonly createWorld: (request: CreateWorldRequest) => void
  readonly openWorld: (world: { readonly sessionId: string }) => void
  readonly removeWorld: (world: WorldListItem) => void
  readonly exportWorld: (world: WorldListItem) => void
  readonly openSettings: () => void
  readonly showHelp: () => void
  readonly changeLanguage: (language: UiLanguage) => void
}

export type HostTitleScreens = {
  /** Draws the open screen again from the current worlds, keeping what the player typed. */
  readonly refresh: () => void
  /** Builds the open screen anew, for a screen that already gave its answer. */
  readonly reopen: () => void
  readonly dispose: () => void
}

type OpenScreen = { readonly refresh: () => void; readonly destroy: () => void }

export const createHostTitleScreens = (context: HostTitleScreensContext): HostTitleScreens => {
  const { document, parent } = context
  let screen: TitleScreen = 'S01'
  let createdFrom: 'S01' | 'S03' = 'S01'
  let open: OpenScreen | undefined

  const showCreate = (from: 'S01' | 'S03'): void => {
    createdFrom = from
    show('S02')
  }

  const build: Readonly<Record<TitleScreen, () => OpenScreen>> = {
    S01: () => {
      const view = createMainMenuTitleView(document, parent, {
        create: () => showCreate('S01'),
        load: context.openWorld,
        worlds: () => show('S03'),
        multiplayer: () => show('S15'),
        settings: context.openSettings,
        help: context.showHelp,
        language: context.changeLanguage,
      })
      const refresh = (): void => view.render(context.worlds().filter(({ sessionId }) => !isServerSessionId(sessionId)))
      return { refresh, destroy: view.destroy }
    },
    S02: () => {
      const view = createCreateWorldView(document, parent, {
        existingNames: context.worlds().map(({ name }) => name),
        onCreateWorld: context.createWorld,
        onBack: () => show(createdFrom),
      })
      // mc-worldgen generates no flat world, and mx-ui offers no way to leave the choice out.
      parent.querySelectorAll('details [role="radio"]')[1]?.setAttribute('disabled', '')
      return { refresh: () => {}, destroy: view.destroy }
    },
    S03: () => {
      const view = createWorldListView(document, parent, {
        play: context.openWorld,
        remove: context.removeWorld,
        exportWorld: context.exportWorld,
        create: () => showCreate('S03'),
        back: () => show('S01'),
      })
      return { refresh: () => view.render(context.worlds()), destroy: view.destroy }
    },
    S15: () => ({ refresh: () => {}, destroy: createHostJoin({ ...context, back: () => show('S01') }).destroy }),
  }

  const refresh = (): void => {
    open?.refresh()
    context.localize()
  }
  const show = (next: TitleScreen): void => {
    open?.destroy()
    parent.replaceChildren()
    screen = next
    open = build[next]()
    refresh()
    parent.scrollIntoView?.({ block: 'start' })
  }

  const handleKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (parent.closest('[inert]') !== null) return
    if (screen === 'S01') {
      if (event.code === 'KeyH' && (event.target === document.body || parent.contains(event.target as Node | null))) context.showHelp()
      return
    }
    if (event.code !== 'Escape') return
    event.preventDefault()
    if (screen === 'S02') return show(createdFrom)
    show(parent.querySelector('[role="alertdialog"]:not([hidden])') === null ? 'S01' : 'S03')
  }
  document.addEventListener('keydown', handleKey)
  show('S01')
  return {
    refresh,
    reopen: () => show(screen),
    dispose: () => {
      document.removeEventListener('keydown', handleKey)
      open?.destroy()
    },
  }
}
