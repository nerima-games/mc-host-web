import {
  decodeFrame,
  encodeFrame,
  TransportError,
  type TransportService,
  type WireText,
} from '@nerima-games/mx-multiplayer'
import { Effect, Queue, Result } from 'effect'
import {
  decodeAnvilWireMessage,
  decodeCraftingWireMessage,
  decodeEnderDragonWireMessage,
  decodeEnchantingWireMessage,
  decodePlayerDamageWireMessage,
  decodeSleepWireMessage,
  decodeWitherWireMessage,
  encodeAnvilCommand,
  encodeCraftingCommand,
  encodeEnderDragonCommand,
  encodeEnchantingCommand,
  encodePlayerDamageCommand,
  type AnvilCommand,
  type AnvilWireMessage,
  type CraftingCommand,
  type CraftingWireMessage,
  type EnderDragonCommand,
  type EnderDragonWireMessage,
  type EnchantingCommand,
  type EnchantingWireMessage,
  type PlayerDamageCommand,
  type PlayerDamageWireMessage,
  type SleepWireMessage,
  type WitherCommand,
  type WitherWireMessage,
} from '@nerima-games/mc-server/shared'

export type WebSocketTransportState = 'connecting' | 'open' | 'closed'

export type WebSocketMessageEvent = {
  readonly data: unknown
}

export type WebSocketCloseEvent = {
  readonly code?: number
  readonly reason?: string
}

export type BrowserWebSocketEventMap = {
  readonly open: unknown
  readonly message: WebSocketMessageEvent
  readonly close: WebSocketCloseEvent
  readonly error: unknown
}

export interface BrowserWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener<K extends keyof BrowserWebSocketEventMap>(
    type: K,
    listener: (event: BrowserWebSocketEventMap[K]) => void,
  ): void
  removeEventListener<K extends keyof BrowserWebSocketEventMap>(
    type: K,
    listener: (event: BrowserWebSocketEventMap[K]) => void,
  ): void
}

/** Marks where a realm transfer arrived in a stream whose messages do not name their realm. */
export type RealmBoundary = { readonly _tag: 'RealmBoundary' }

export interface BrowserWebSocketTransport extends TransportService {
  readonly close: Effect.Effect<void>
  readonly rejectLimit: (detail: string) => void
  readonly limitReason: () => string | undefined
  readonly sleepInbound: Queue.Dequeue<SleepWireMessage>
  readonly witherInbound: Queue.Dequeue<WitherWireMessage | RealmBoundary>
  readonly enderDragonInbound: Queue.Dequeue<EnderDragonWireMessage | RealmBoundary>
  readonly playerDamageInbound: Queue.Dequeue<PlayerDamageWireMessage>
  readonly craftingInbound: Queue.Dequeue<CraftingWireMessage>
  readonly anvilInbound: Queue.Dequeue<AnvilWireMessage>
  readonly enchantingInbound: Queue.Dequeue<EnchantingWireMessage>
  readonly sendSleep: (message: SleepWireMessage) => Effect.Effect<void, TransportError>
  readonly sendWither: (command: WitherCommand) => Effect.Effect<void, TransportError>
  readonly sendEnderDragon: (command: EnderDragonCommand) => Effect.Effect<void, TransportError>
  readonly sendPlayerDamage: (command: PlayerDamageCommand) => Effect.Effect<void, TransportError>
  readonly sendCrafting: (command: CraftingCommand) => Effect.Effect<void, TransportError>
  readonly sendAnvil: (command: AnvilCommand) => Effect.Effect<void, TransportError>
  readonly sendEnchanting: (command: EnchantingCommand) => Effect.Effect<void, TransportError>
  readonly state: () => WebSocketTransportState
  readonly isAuthenticated: () => boolean
  /**
   * Call regularly: sends at most one `Ping` a second and returns the response
   * time in milliseconds. A server silent for 15 seconds closes the transport.
   */
  readonly heartbeat: () => number | undefined
}

const PING_INTERVAL_MS = 1000
const PING_TIMEOUT_MS = 15_000

export type BrowserWebSocketTransportOptions = {
  readonly url: string
  readonly socketFactory?: (url: string) => BrowserWebSocketLike
  readonly inboundCapacity?: number
  /** Milliseconds on a monotonic clock. */
  readonly now?: () => number
  readonly reconnectAuth?: {
    readonly playerId: string
    readonly loadToken: () => string | undefined
    readonly saveToken: (token: string) => void
    readonly loadRegistrationToken?: () => string | undefined
    readonly clearRegistrationToken?: () => void
  }
}

type PlayerResumeAccepted = {
  readonly _tag: 'PlayerResumeAccepted'
  readonly player: string
  readonly token: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRealmTransfer = (frame: string): boolean => {
  if (!frame.includes('"RealmTransferSnapshot"')) return false
  const decoded = decodeFrame(frame)
  return Result.isSuccess(decoded) && decoded.success._tag === 'RealmTransferSnapshot'
}

const decodePlayerResumeAccepted = (frame: string): PlayerResumeAccepted | undefined => {
  let value: unknown
  try {
    value = JSON.parse(frame)
  } catch {
    return undefined
  }
  if (!isRecord(value)) return undefined
  const record = value
  const keys = Object.keys(record)
  if (
    keys.length !== 3 ||
    !keys.includes('_tag') ||
    !keys.includes('player') ||
    !keys.includes('token') ||
    record['_tag'] !== 'PlayerResumeAccepted' ||
    typeof record['player'] !== 'string' ||
    typeof record['token'] !== 'string' ||
    record['token'].length > 256
  ) {
    return undefined
  }
  return {
    _tag: 'PlayerResumeAccepted',
    player: record['player'],
    token: record['token'],
  }
}

const defaultSocketFactory = (url: string): BrowserWebSocketLike => new WebSocket(url)

const closeDetail = (event: WebSocketCloseEvent): string => {
  const code = event.code === undefined ? 'unknown' : String(event.code)
  const reason = event.reason === undefined || event.reason.length === 0 ? 'no reason' : event.reason
  return `websocket closed (${code}: ${reason})`
}

export const makeBrowserWebSocketTransport = (
  options: BrowserWebSocketTransportOptions,
): Effect.Effect<BrowserWebSocketTransport, TransportError> =>
  Effect.gen(function* () {
    const capacity = options.inboundCapacity ?? 256
    if (!Number.isInteger(capacity) || capacity <= 0) {
      return yield* Effect.fail(
        new TransportError({
          reason: 'not-connected',
          detail: `inboundCapacity must be a positive integer, received ${String(capacity)}`,
        }),
      )
    }

    const inbound = yield* Queue.unbounded<WireText>()
    const sleepInbound = yield* Queue.unbounded<SleepWireMessage>()
    const witherInbound = yield* Queue.unbounded<WitherWireMessage | RealmBoundary>()
    const enderDragonInbound = yield* Queue.unbounded<EnderDragonWireMessage | RealmBoundary>()
    const playerDamageInbound = yield* Queue.unbounded<PlayerDamageWireMessage>()
    const craftingInbound = yield* Queue.unbounded<CraftingWireMessage>()
    const anvilInbound = yield* Queue.unbounded<AnvilWireMessage>()
    const enchantingInbound = yield* Queue.unbounded<EnchantingWireMessage>()
    const tracked: Array<{ queue: Queue.Dequeue<unknown>; lengths: Array<number> }> =
      [inbound, sleepInbound, witherInbound, enderDragonInbound, playerDamageInbound, craftingInbound, anvilInbound, enchantingInbound].map((queue) => ({ queue, lengths: [] }))
    const socket = yield* Effect.try({
      try: () => (options.socketFactory ?? defaultSocketFactory)(options.url),
      catch: (cause) =>
        new TransportError({
          reason: 'not-connected',
          detail: `websocket construction failed: ${String(cause)}`,
        }),
    })

    const now = options.now ?? (() => performance.now())
    let nextPingNonce = 0
    let pendingPing: { readonly nonce: number; readonly sentAt: number } | undefined
    let lastPingAt = Number.NEGATIVE_INFINITY
    let roundTripMs: number | undefined
    let currentState: WebSocketTransportState = 'connecting'
    let listenersAttached = true
    let disposed = false
    let awaitingResume = options.reconnectAuth !== undefined
    let authenticated = false
    let limitReason: string | undefined
    let sentRegistrationToken = false
    let terminalError = new TransportError({
      reason: 'closed',
      detail: 'websocket transport is closed',
    })

    const detachListeners = (): void => {
      if (!listenersAttached) return
      listenersAttached = false
      socket.removeEventListener('open', handleOpen)
      socket.removeEventListener('message', handleMessage)
      socket.removeEventListener('close', handleClose)
      socket.removeEventListener('error', handleError)
    }

    const terminate = (error: TransportError, shutdownInbound: boolean): void => {
      if (currentState === 'closed') return
      currentState = 'closed'
      authenticated = false
      terminalError = error
      detachListeners()
      if (shutdownInbound) Effect.runSync(Queue.shutdown(inbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(sleepInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(witherInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(enderDragonInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(playerDamageInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(craftingInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(anvilInbound))
      if (shutdownInbound) Effect.runSync(Queue.shutdown(enchantingInbound))
    }

    const clearInbound = (): void => {
      for (const entry of tracked) {
        for (let remaining = Queue.sizeUnsafe(entry.queue); remaining > 0; remaining--) Queue.takeUnsafe(entry.queue)
        entry.lengths.length = 0
      }
    }

    const rejectLimit = (detail: string): void => {
      if (currentState === 'closed') return
      limitReason = detail
      terminate(new TransportError({ reason: 'closed', detail }), false)
      clearInbound()
      socket.close(4009, detail)
    }

    const offerInbound = <A>(queue: Queue.Queue<A>, message: A, length: number): boolean => {
      for (const entry of tracked) {
        const removed = entry.lengths.length - Queue.sizeUnsafe(entry.queue)
        if (removed > 0) entry.lengths.splice(0, removed)
      }
      const count = tracked.reduce((total, entry) => total + entry.lengths.length, 0)
      const bytes = tracked.reduce((total, entry) => total + entry.lengths.reduce((sum, size) => sum + size, 0), 0)
      if (count >= 1024 || bytes + length > 8 * 1024 * 1024) {
        rejectLimit('websocket inbound queue limit exceeded')
        return false
      }
      const entry = tracked.find((candidate) => candidate.queue === queue)
      if (entry === undefined) return false
      if (Queue.offerUnsafe(queue, message)) entry.lengths.push(length)
      return true
    }

    function handleOpen(): void {
      if (currentState !== 'connecting') return
      currentState = 'open'
      if (options.reconnectAuth === undefined) {
        authenticated = true
        return
      }
      try {
        const token = options.reconnectAuth.loadToken()
        const registrationToken =
          token === undefined ? options.reconnectAuth.loadRegistrationToken?.() : undefined
        sentRegistrationToken = registrationToken !== undefined
        socket.send(
          JSON.stringify({
            _tag: 'PlayerResume',
            player: options.reconnectAuth.playerId,
            token,
            registrationToken,
          }),
        )
      } catch (cause) {
        terminate(
          new TransportError({
            reason: 'send-failed',
            detail: `websocket resume authentication failed: ${String(cause)}`,
          }),
          false,
        )
      }
    }

    function handleMessage(event: WebSocketMessageEvent): void {
      if (currentState !== 'open' || typeof event.data !== 'string') return
      if (event.data.length > 1_048_576) {
        rejectLimit('websocket frame limit exceeded')
        return
      }
      if (options.reconnectAuth !== undefined) {
        let parsed: unknown
        try {
          parsed = JSON.parse(event.data)
        } catch {
          parsed = undefined
        }
        if (
          isRecord(parsed) &&
          parsed['_tag'] === 'PlayerResumeAccepted'
        ) {
          if (!awaitingResume) return
          const accepted = decodePlayerResumeAccepted(event.data)
          if (accepted === undefined || accepted.player !== options.reconnectAuth.playerId) {
            terminate(
              new TransportError({
                reason: 'not-connected',
                detail: 'invalid websocket resume authentication response',
              }),
              false,
            )
            clearInbound()
            socket.close(4009, 'invalid websocket resume authentication response')
            return
          }
          try {
            options.reconnectAuth.saveToken(accepted.token)
            if (sentRegistrationToken) options.reconnectAuth.clearRegistrationToken?.()
          } catch (cause) {
            terminate(
              new TransportError({
                reason: 'not-connected',
                detail: `failed to persist websocket resume token: ${String(cause)}`,
              }),
              false,
            )
            return
          }
          awaitingResume = false
          authenticated = true
          return
        }
      }
      if (event.data.includes('"Pong"')) {
        const decoded = decodeFrame(event.data)
        if (Result.isSuccess(decoded) && decoded.success._tag === 'Pong') {
          if (pendingPing?.nonce === decoded.success.nonce) {
            roundTripMs = now() - pendingPing.sentAt
            pendingPing = undefined
          }
          return
        }
      }
      const sleepMessage = decodeSleepWireMessage(event.data)
      if (sleepMessage !== undefined) {
        offerInbound(sleepInbound, sleepMessage, event.data.length)
        return
      }
      const witherMessage = decodeWitherWireMessage(event.data)
      if (witherMessage !== undefined) {
        offerInbound(witherInbound, witherMessage, event.data.length)
        return
      }
      const enderDragonMessage = decodeEnderDragonWireMessage(event.data)
      if (enderDragonMessage !== undefined) {
        offerInbound(enderDragonInbound, enderDragonMessage, event.data.length)
        return
      }
      const playerDamageMessage = decodePlayerDamageWireMessage(event.data)
      if (playerDamageMessage !== undefined) {
        offerInbound(playerDamageInbound, playerDamageMessage, event.data.length)
        return
      }
      const craftingMessage = decodeCraftingWireMessage(event.data)
      if (craftingMessage !== undefined) {
        offerInbound(craftingInbound, craftingMessage, event.data.length)
        return
      }
      const anvilMessage = decodeAnvilWireMessage(event.data)
      if (anvilMessage !== undefined) {
        offerInbound(anvilInbound, anvilMessage, event.data.length)
        return
      }
      const enchantingMessage = decodeEnchantingWireMessage(event.data)
      if (enchantingMessage !== undefined) {
        offerInbound(enchantingInbound, enchantingMessage, event.data.length)
        return
      }
      if (isRealmTransfer(event.data)) {
        if (!offerInbound(witherInbound, { _tag: 'RealmBoundary' }, event.data.length)) return
        if (!offerInbound(enderDragonInbound, { _tag: 'RealmBoundary' }, event.data.length)) return
      }
      offerInbound(inbound, event.data, event.data.length)
    }

    function handleClose(event: WebSocketCloseEvent): void {
      terminate(
        new TransportError({ reason: 'closed', detail: closeDetail(event) }),
        false,
      )
    }

    function handleError(): void {
      terminate(
        new TransportError({ reason: 'send-failed', detail: 'websocket emitted an error event' }),
        false,
      )
    }

    socket.addEventListener('open', handleOpen)
    socket.addEventListener('message', handleMessage)
    socket.addEventListener('close', handleClose)
    socket.addEventListener('error', handleError)

    /** The failure that kept the frame from being sent, if any. */
    const transmit = (frame: WireText): TransportError | undefined => {
      if (currentState === 'closed') return terminalError
      if (currentState !== 'open' || socket.readyState !== 1 || awaitingResume) {
        return new TransportError({
          reason: 'not-connected',
          detail: awaitingResume
            ? 'send attempted before websocket resume authentication completed'
            : 'send attempted while websocket was not open',
        })
      }
      try {
        socket.send(frame)
        return undefined
      } catch (cause) {
        const error = new TransportError({
          reason: 'send-failed',
          detail: `websocket send failed: ${String(cause)}`,
        })
        terminate(error, false)
        return error
      }
    }

    const send = (frame: WireText): Effect.Effect<void, TransportError> =>
      Effect.suspend(() => {
        const failure = transmit(frame)
        return failure === undefined ? Effect.void : Effect.fail(failure)
      })

    const close = Effect.sync(() => {
      if (disposed) return
      disposed = true
      const shouldCloseSocket = socket.readyState === 0 || socket.readyState === 1
      terminate(
        new TransportError({ reason: 'closed', detail: 'websocket transport disposed locally' }),
        false,
      )
      detachListeners()
      Effect.runSync(Queue.shutdown(inbound))
      Effect.runSync(Queue.shutdown(sleepInbound))
      Effect.runSync(Queue.shutdown(witherInbound))
      Effect.runSync(Queue.shutdown(enderDragonInbound))
      Effect.runSync(Queue.shutdown(playerDamageInbound))
      Effect.runSync(Queue.shutdown(craftingInbound))
      Effect.runSync(Queue.shutdown(anvilInbound))
      Effect.runSync(Queue.shutdown(enchantingInbound))
      if (shouldCloseSocket) socket.close(1000, 'transport disposed')
    })

    const heartbeat = (): number | undefined => {
      if (currentState !== 'open' || !authenticated) return undefined
      const at = now()
      if (pendingPing !== undefined && at - pendingPing.sentAt >= PING_TIMEOUT_MS) {
        terminate(new TransportError({ reason: 'closed', detail: 'websocket server stopped responding' }), false)
        socket.close(4000, 'no response')
        return undefined
      }
      if (pendingPing === undefined && at - lastPingAt >= PING_INTERVAL_MS) {
        const frame = encodeFrame({ _tag: 'Ping', nonce: nextPingNonce })
        if (Result.isSuccess(frame)) {
          pendingPing = { nonce: nextPingNonce, sentAt: at }
          lastPingAt = at
          nextPingNonce += 1
          // A failed send has already terminated the transport.
          transmit(frame.success)
        }
      }
      return pendingPing === undefined ? roundTripMs : Math.max(roundTripMs ?? 0, at - pendingPing.sentAt)
    }
    const sendSleep = (message: SleepWireMessage): Effect.Effect<void, TransportError> =>
      send(JSON.stringify(message))
    const sendWither = (command: WitherCommand): Effect.Effect<void, TransportError> =>
      send(JSON.stringify({ _tag: 'WitherCommand', command }))
    const sendEnderDragon = (command: EnderDragonCommand): Effect.Effect<void, TransportError> =>
      send(encodeEnderDragonCommand(command))
    const sendPlayerDamage = (command: PlayerDamageCommand): Effect.Effect<void, TransportError> =>
      send(encodePlayerDamageCommand(command))
    const sendCrafting = (command: CraftingCommand): Effect.Effect<void, TransportError> =>
      send(encodeCraftingCommand(command))
    const sendAnvil = (command: AnvilCommand): Effect.Effect<void, TransportError> =>
      send(encodeAnvilCommand(command))
    const sendEnchanting = (command: EnchantingCommand): Effect.Effect<void, TransportError> =>
      send(encodeEnchantingCommand(command))
    return {
      send,
      inbound,
      rejectLimit,
      limitReason: () => limitReason,
      sleepInbound,
      witherInbound,
      enderDragonInbound,
      playerDamageInbound,
      craftingInbound,
      anvilInbound,
      enchantingInbound,
      sendSleep,
      sendWither,
      sendEnderDragon,
      sendPlayerDamage,
      sendCrafting,
      sendAnvil,
      sendEnchanting,
      close,
      state: () => currentState,
      isAuthenticated: () => authenticated,
      heartbeat,
    }
  })
