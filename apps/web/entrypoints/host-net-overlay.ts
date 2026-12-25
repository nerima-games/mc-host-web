import {
  createMultiplayerOverlayView,
  ScreenQuantitySchema,
  UiMessageTextSchema,
  type ChatLine,
  type DomElement,
  type DomElementFactory,
  type MultiplayerOverlayModel,
} from '@nerima-games/mx-ui'
import { Schema } from 'effect'

import type { SessionModal } from './host-session-overlays'

const quantity = Schema.decodeUnknownSync(ScreenQuantitySchema)
const text = Schema.decodeUnknownSync(UiMessageTextSchema)

const CHAT_LINES = 10
const UNSTABLE_LATENCY_MS = 500
const UNSTABLE_AFTER_SECS = 5
export const RECONNECT_DELAYS_SECS = [2, 4, 8, 16, 30] as const

export type ConnectionSample = {
  readonly closed: boolean
  /** Response time of this connection, `undefined` until the server first answers. */
  readonly latencyMs: number | undefined
  readonly server: string
  /** Display names, this client's own first. */
  readonly players: ReadonlyArray<string>
}

const PROBE_TIMEOUT_MS = 10_000

export type ServerReachability = 'reachable' | 'timeout' | 'refused'

export const checkMultiplayerServer = (url: string | URL): Promise<ServerReachability> =>
  new Promise((resolve) => {
    const socket = new WebSocket(url)
    const settle = (result: ServerReachability): void => {
      clearTimeout(timeout)
      socket.close()
      resolve(result)
    }
    const timeout = setTimeout(() => settle('timeout'), PROBE_TIMEOUT_MS)
    socket.addEventListener('open', () => settle('reachable'))
    socket.addEventListener('error', () => settle('refused'))
  })

export const probeMultiplayerServer = async (url: string | undefined): Promise<boolean> =>
  url !== undefined && await checkMultiplayerServer(url) === 'reachable'

export type HostNetOverlay = {
  readonly openChat: () => void
  /** True while the player-list key is down. */
  readonly holdPlayerList: (held: boolean) => void
  readonly recordChat: (name: string, message: string) => void
  /** Once per animation frame, paused or not. `sample` is `undefined` in single player. */
  readonly update: (nowSecs: number, sample: ConnectionSample | undefined) => void
  readonly modal: SessionModal
}

type Reconnect = {
  readonly attempt: number
  readonly nextAtSecs: number
  readonly probing: boolean
  readonly gaveUp: boolean
}

type KeyListener = (event: { readonly code: string; preventDefault: () => void }) => void

/**
 * Tab belongs to the browser's focus navigation, so it is taken only while the game holds the pointer:
 * Escape releases the pointer and gives Tab back.
 */
export const bindPlayerListKey = (context: {
  readonly on: (type: 'keydown' | 'keyup' | 'blur', listener: KeyListener) => void
  readonly capturing: () => boolean
  readonly hold: (held: boolean) => void
}): void => {
  context.on('keydown', (event) => {
    if (event.code !== 'Tab' || !context.capturing()) return
    event.preventDefault()
    context.hold(true)
  })
  context.on('keyup', (event) => {
    if (event.code === 'Tab') context.hold(false)
  })
  context.on('blur', () => context.hold(false))
}

export const createHostNetOverlay = (context: {
  readonly factory: DomElementFactory
  readonly parent: DomElement
  readonly releasePointer: () => void
  readonly sendChat: (message: string) => void
  /** Resolves to whether the server accepts a new connection. */
  readonly probeServer: () => Promise<boolean>
  /** Joins again from a fresh page; the stored resume token restores the player. */
  readonly rejoin: () => void
  readonly quitToTitle: () => void
}): HostNetOverlay => {
  const lines: Array<ChatLine> = []
  let typing = false
  let listing = false
  let slowSinceSecs: number | undefined
  let reconnect: Reconnect | undefined
  let lastNowSecs = 0

  const probe = (): void => {
    const current = reconnect
    if (current === undefined || current.probing || current.gaveUp) return
    reconnect = { ...current, probing: true }
    void context.probeServer().catch(() => false).then((reachable) => {
      if (reachable) return context.rejoin()
      const delay = RECONNECT_DELAYS_SECS[current.attempt]
      reconnect = delay === undefined
        ? { ...current, probing: false, gaveUp: true }
        : { attempt: current.attempt + 1, nextAtSecs: lastNowSecs + delay, probing: false, gaveUp: false }
    })
  }

  const view = createMultiplayerOverlayView(context.factory, context.parent, {
    send: (message) => context.sendChat(message),
    close: () => { typing = false },
    // No line is ever marked failed: the transport reports no per-message delivery.
    retry: () => undefined,
    reconnectNow: probe,
    quitToTitle: context.quitToTitle,
  })

  const model = (nowSecs: number, sample: ConnectionSample | undefined): MultiplayerOverlayModel | undefined => {
    if (reconnect !== undefined) {
      return { state: 'disconnected', attempt: quantity(reconnect.attempt), gaveUp: reconnect.gaveUp }
    }
    if (typing) return { state: 'typing', lines, rateLimited: false }
    const latencyMs = sample?.latencyMs
    if (listing && sample !== undefined && latencyMs !== undefined) {
      return {
        state: 'playerList',
        server: text(sample.server),
        latency: quantity(Math.round(latencyMs)),
        // The protocol carries neither an authoritative player nor who is waiting to respawn.
        participants: sample.players.map((name, index) => ({ name: text(name), you: index === 0, host: false, respawning: false })),
      }
    }
    if (latencyMs !== undefined && slowSinceSecs !== undefined && nowSecs - slowSinceSecs >= UNSTABLE_AFTER_SECS) {
      return { state: 'unstable', latency: quantity(Math.round(latencyMs)) }
    }
    return undefined
  }

  return {
    openChat: () => {
      if (reconnect !== undefined) return
      typing = true
      context.releasePointer()
    },
    holdPlayerList: (held) => { listing = held },
    recordChat: (name, message) => {
      lines.push({ tone: 'player', name: text(name), text: text(message), failed: false })
      if (lines.length > CHAT_LINES) lines.shift()
    },
    update: (nowSecs, sample) => {
      lastNowSecs = nowSecs
      slowSinceSecs = (sample?.latencyMs ?? 0) > UNSTABLE_LATENCY_MS ? slowSinceSecs ?? nowSecs : undefined
      if (sample?.closed === true && reconnect === undefined) {
        typing = false
        reconnect = { attempt: 1, nextAtSecs: nowSecs + RECONNECT_DELAYS_SECS[0], probing: false, gaveUp: false }
        context.releasePointer()
      }
      if (reconnect !== undefined && nowSecs >= reconnect.nextAtSecs) probe()
      view.render(model(nowSecs, sample))
    },
    modal: {
      isOpen: () => typing || reconnect !== undefined,
      // Escape closes the chat; the disconnect dialog closes only through its buttons.
      dismiss: () => { typing = false },
    },
  }
}
