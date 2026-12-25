import { PROTOCOL_VERSION } from '@nerima-games/mx-multiplayer'
import {
  createMultiplayerJoinView,
  SCREEN_STRINGS,
  ScreenIndexSchema,
  type MultiplayerFailure,
  type MultiplayerJoinModel,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import { Result, Schema } from 'effect'

import { multiplayerServerUrl } from '../multiplayer-url'
import { createSessionHref, multiplayerHref, serverSessionId } from '../session-navigation'
import { namespacedKey } from '../storage-namespace'
import type { ServerReachability } from './host-net-overlay'
import { createTitleButton } from './title-button'

export const MULTIPLAYER_PLAYER_KEY: string = namespacedKey('multiplayer-player')
const ADDRESS_KEY = namespacedKey('multiplayer-address')
const NAME_KEY = namespacedKey('multiplayer-name')

const MAX_RECENT_SERVERS = 5

const index = Schema.decodeUnknownSync(ScreenIndexSchema)

export type JoinStorage = Pick<Storage, 'getItem' | 'setItem'>

export const readRemembered = (getStorage: () => JoinStorage, key: string): string => {
  const stored = Result.try(() => getStorage().getItem(key))
  if (Result.isFailure(stored)) console.warn('[mc-compose] the last multiplayer entry could not be read', stored.failure)
  return Result.getOrElse(stored, () => null)?.trim() ?? ''
}

export const remember = (getStorage: () => JoinStorage, key: string, value: string): void => {
  const stored = Result.try(() => getStorage().setItem(key, value))
  if (Result.isFailure(stored)) console.error('[mc-compose] the multiplayer entry lasts for this visit only', stored.failure)
}

/** A server keeps a player's inventory and position under this id, so a join reuses the last one. */
export const multiplayerPlayerId = (getStorage: () => JoinStorage, crypto: Pick<Crypto, 'randomUUID'>): string =>
  readRemembered(getStorage, MULTIPLAYER_PLAYER_KEY) || `player-${crypto.randomUUID().slice(0, 8)}`

const FAILURES: Readonly<Record<Exclude<ServerReachability, 'reachable'>, MultiplayerFailure>> = {
  timeout: { tag: 'Timeout' },
  refused: { tag: 'Refused' },
}

export type HostJoinContext = {
  readonly document: Document
  readonly parent: HTMLElement
  readonly pageUrl: () => string
  readonly getStorage: () => JoinStorage
  readonly crypto: Pick<Crypto, 'randomUUID'>
  readonly checkServer: (url: URL) => Promise<ServerReachability>
  readonly navigate: (href: string) => void
  readonly localize: () => void
  readonly language: () => UiLanguage
  /** Addresses of the servers this browser keeps a world of. */
  readonly servers: () => ReadonlyArray<string>
  readonly back: () => void
}

/**
 * mx-ui lists a recent server with its player count and response time, or as not responding. The
 * protocol tells neither before a join, so the addresses are offered here without a claim.
 */
const addRecentServers = (context: HostJoinContext): ((language: UiLanguage) => void) => {
  const { document, parent } = context
  const last = readRemembered(context.getStorage, ADDRESS_KEY).toLowerCase()
  const servers = [...context.servers()]
    .sort((left, right) => Number(right === last) - Number(left === last))
    .slice(0, MAX_RECENT_SERVERS)
  if (servers.length === 0) return () => {}
  const heading = document.createElement('p')
  const list = document.createElement('div')
  list.setAttribute('data-title-recent', '')
  list.append(heading, ...servers.map((address) => {
    const button = createTitleButton(document, 'recent-server', () => {
      const input = parent.querySelector<HTMLInputElement>('[data-testid="input-S15-address"]')
      if (input === null) return
      input.value = address
      input.dispatchEvent(new Event('input'))
    })
    button.textContent = address
    return button
  }))
  parent.querySelector('[data-screen="S15"] ol')?.after(list)
  return (language) => { heading.textContent = SCREEN_STRINGS['mp.recent'][language] }
}

export const createHostJoin = (context: HostJoinContext): { readonly refresh: () => void; readonly destroy: () => void } => {
  let attempt = 0
  let destroyed = false
  const render = (phase: { readonly phase: 'idle' }
    | { readonly phase: 'connecting'; readonly step: 0 | 1 }
    | { readonly phase: 'failed'; readonly failure: MultiplayerFailure }): void => {
    const model: MultiplayerJoinModel = { attempt: index(attempt), protocol: index(PROTOCOL_VERSION), recent: [], ...phase }
    view.render(model)
    context.localize()
  }
  const join = async (address: string, displayName: string): Promise<void> => {
    attempt += 1
    render({ phase: 'connecting', step: 0 })
    const server = multiplayerServerUrl(address, context.pageUrl())
    if (!server.ok) return render({ phase: 'failed', failure: { tag: 'DnsFailed' } })
    const reachability = await context.checkServer(server.url)
    if (destroyed) return
    if (reachability !== 'reachable') return render({ phase: 'failed', failure: FAILURES[reachability] })
    render({ phase: 'connecting', step: 1 })
    const player = multiplayerPlayerId(context.getStorage, context.crypto)
    const name = displayName.trim()
    remember(context.getStorage, MULTIPLAYER_PLAYER_KEY, player)
    remember(context.getStorage, ADDRESS_KEY, address.trim())
    remember(context.getStorage, NAME_KEY, name)
    context.navigate(multiplayerHref(
      createSessionHref(serverSessionId(server.url.host), { name: server.url.host.slice(0, 128), mode: 'survival', difficulty: 'normal' }),
      { url: server.url.href, player, name },
    ))
  }
  const view = createMultiplayerJoinView(context.document, context.parent, {
    initial: {
      address: readRemembered(context.getStorage, ADDRESS_KEY),
      displayName: readRemembered(context.getStorage, NAME_KEY),
    },
    onJoin: ({ address, displayName }) => { void join(address, displayName) },
    onBack: context.back,
  })
  const cancel = createTitleButton(context.document, 'cancel-join', context.back)
  context.parent.querySelector('[data-testid="btn-S15-join"]')?.after(cancel)
  const nameRecentServers = addRecentServers(context)
  render({ phase: 'idle' })
  return {
    refresh: () => {
      const language = context.language()
      cancel.textContent = SCREEN_STRINGS['common.cancel'][language]
      nameRecentServers(language)
    },
    destroy: () => {
      destroyed = true
      view.destroy()
    },
  }
}
