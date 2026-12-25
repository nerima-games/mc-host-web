import {
  createCreateWorldView,
  createMainMenuTitleView,
  createWorldListView,
  SCREEN_STRINGS,
  type CreateWorldRequest,
  type UiLanguage,
  type WorldListItem,
  type WorldListStorage,
} from '@nerima-games/mx-ui'

import { isServerSessionId } from '../session-navigation'
import type { ListedWorld } from '../world-record'
import { createHostJoin, type HostJoinContext } from './host-join'
import { createTitleButton } from './title-button'

export type TitleScreen = 'S01' | 'S02' | 'S03' | 'S15'

export type HostTitleScreensContext = Omit<HostJoinContext, 'back' | 'servers'> & {
  readonly version: string
  readonly worlds: () => ReadonlyArray<ListedWorld>
  readonly createWorld: (request: CreateWorldRequest) => void
  readonly openWorld: (world: { readonly sessionId: string }) => void
  readonly removeWorld: (world: WorldListItem) => Promise<void>
  readonly storageUsage: () => Promise<WorldListStorage | undefined>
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
      view.root.style.setProperty('--app-version', JSON.stringify(`v${context.version} · `))
      const refresh = (): void => view.render(context.worlds()
        .filter(({ sessionId }) => !isServerSessionId(sessionId))
        // mx-ui describes the world it continues by its name alone.
        .map((world) => world.access === 'ready' ? { ...world, name: world.continueText ?? world.name } : world))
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
      const back = createTitleButton(document, 'back', () => show(createdFrom))
      parent.querySelector('h1')?.after(back)
      const language = context.language()
      back.textContent = SCREEN_STRINGS['common.back'][language]
      return {
        // mx-ui fills in the default name once, in the language of that moment.
        refresh: () => { if (context.language() !== language) show('S02') },
        destroy: view.destroy,
      }
    },
    S03: () => {
      let worlds = context.worlds()
      let storage: WorldListStorage | undefined
      let measurement = 0
      let left = false
      const measure = async (): Promise<void> => {
        measurement += 1
        const started = measurement
        const measured = await context.storageUsage()
        if (left || started !== measurement) return
        storage = measured
        // mx-ui puts every row in place again, which drops the focus from it.
        const focused = parent.querySelector<HTMLElement>(':focus')
        render()
        focused?.focus({ preventScroll: true })
        context.localize()
      }
      // An open confirmation keeps the world it was opened with, and its play time follows the language.
      const current = (world: ListedWorld): WorldListItem => Object.defineProperty({ ...world }, 'playTime', {
        get: () => worlds.find(({ sessionId }) => sessionId === world.sessionId)?.playTime,
      })
      const view = createWorldListView(document, parent, {
        play: context.openWorld,
        remove: (world) => { void context.removeWorld(world).then(measure) },
        exportWorld: context.exportWorld,
        create: () => showCreate('S03'),
        back: () => show('S01'),
      })
      const render = (): void => {
        worlds = context.worlds()
        view.render(worlds.map(current), storage)
        // A removed world keeps its hidden row before the listed ones.
        const rows = [...parent.querySelectorAll('article')]
        const lastPlayed = worlds[0]?.lastPlayed === undefined ? undefined : rows.at(-worlds.length)
        for (const row of rows) row.toggleAttribute('data-last-played', row === lastPlayed)
      }
      void measure()
      return {
        refresh: render,
        destroy: () => {
          left = true
          view.destroy()
        },
      }
    },
    S15: () => createHostJoin({
      ...context,
      servers: () => context.worlds()
        .filter(({ sessionId }) => isServerSessionId(sessionId))
        .map(({ name }) => name),
      back: () => show('S01'),
    }),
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
    if (parent.closest('[inert]') !== null || parent.getAttribute('aria-busy') === 'true') return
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
