import { encodeFrame, TransportError, type WireText } from '@nerima-games/mx-multiplayer'
import { Effect, Queue, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  makeBrowserWebSocketTransport,
  type BrowserWebSocketEventMap,
  type BrowserWebSocketLike,
} from '../apps/web/multiplayer-websocket'

class SocketDouble implements BrowserWebSocketLike {
  readyState = 0
  readonly sent: Array<string> = []
  readonly closes: Array<readonly [number | undefined, string | undefined]> = []
  readonly listeners: {
    [K in keyof BrowserWebSocketEventMap]: Set<(event: BrowserWebSocketEventMap[K]) => void>
  } = {
    open: new Set(),
    message: new Set(),
    close: new Set(),
    error: new Set(),
  }
  sendFailure: unknown | undefined

  send(data: string): void {
    if (this.sendFailure !== undefined) throw this.sendFailure
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.closes.push([code, reason])
  }

  addEventListener<K extends keyof BrowserWebSocketEventMap>(
    type: K,
    listener: (event: BrowserWebSocketEventMap[K]) => void,
  ): void {
    this.listeners[type].add(listener)
  }

  removeEventListener<K extends keyof BrowserWebSocketEventMap>(
    type: K,
    listener: (event: BrowserWebSocketEventMap[K]) => void,
  ): void {
    this.listeners[type].delete(listener)
  }

  emit<K extends keyof BrowserWebSocketEventMap>(type: K, event: BrowserWebSocketEventMap[K]): void {
    if (type === 'open') this.readyState = 1
    if (type === 'close') this.readyState = 3
    for (const listener of this.listeners[type]) listener(event)
  }

  listenerCount(): number {
    return Object.values(this.listeners).reduce((count, listeners) => count + listeners.size, 0)
  }
}

const matchResult = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onFailure: (left) => ({ _tag: 'Left' as const, left }),
    onSuccess: (right) => ({ _tag: 'Right' as const, right }),
  })

const makeTransport = (socket: SocketDouble, inboundCapacity = 2) =>
  Effect.runPromise(
    makeBrowserWebSocketTransport({
      url: 'ws://example.test/world',
      socketFactory: () => socket,
      inboundCapacity,
    }),
  )

const makeAuthenticatedTransport = (
  socket: SocketDouble,
  auth: {
    readonly playerId: string
    readonly loadToken: () => string | undefined
    readonly saveToken: (token: string) => void
    readonly loadRegistrationToken?: () => string | undefined
    readonly clearRegistrationToken?: () => void
  },
) =>
  Effect.runPromise(
    makeBrowserWebSocketTransport({
      url: 'ws://example.test/world',
      socketFactory: () => socket,
      reconnectAuth: auth,
    }),
  )

describe('browser websocket transport', () => {
  it.each(['frame', 'queue'])('exposes the %s limit reason after disconnecting', async (limit) => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    socket.emit('open', undefined)
    if (limit === 'frame') socket.emit('message', { data: 'x'.repeat(1_048_577) })
    else for (let index = 0; index < 1025; index++) socket.emit('message', { data: 'x' })
    expect(transport.limitReason()).toBe(`websocket ${limit === 'frame' ? 'frame' : 'inbound queue'} limit exceeded`)
  })
  it('accepts the frame length limit and closes and empties queues one character above it', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    socket.emit('open', undefined)
    socket.emit('message', { data: 'x'.repeat(1_048_576) })
    expect(transport.state()).toBe('open')
    socket.emit('message', { data: 'x'.repeat(1_048_577) })
    expect(transport.state()).toBe('closed')
    expect(socket.closes).toEqual([[4009, 'websocket frame limit exceeded']])
    expect(await Effect.runPromise(Queue.clear(transport.inbound))).toEqual([])
  })

  it('limits the combined queue count and releases capacity when a queue is drained', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    socket.emit('open', undefined)
    const sleep = JSON.stringify({ _tag: 'SleepEvents', revision: 1, events: [] })
    socket.emit('message', { data: sleep })
    for (let i = 0; i < 1023; i++) socket.emit('message', { data: 'x' })
    expect(transport.state()).toBe('open')
    expect(await Effect.runPromise(Queue.clear(transport.sleepInbound))).toHaveLength(1)
    socket.emit('message', { data: 'x' })
    expect(transport.state()).toBe('open')
    socket.emit('message', { data: 'x' })
    expect(transport.state()).toBe('closed')
    expect(await Effect.runPromise(Queue.clear(transport.inbound))).toEqual([])
    expect(await Effect.runPromise(Queue.clear(transport.sleepInbound))).toEqual([])
  })

  it('limits queued frame lengths to eight MiB and frees length on removal', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    socket.emit('open', undefined)
    const frame = 'x'.repeat(1_048_576)
    for (let i = 0; i < 8; i++) socket.emit('message', { data: frame })
    expect(transport.state()).toBe('open')
    expect(await Effect.runPromise(Queue.take(transport.inbound))).toBe(frame)
    socket.emit('message', { data: frame })
    expect(transport.state()).toBe('open')
    socket.emit('message', { data: 'x' })
    expect(transport.state()).toBe('closed')
    expect(await Effect.runPromise(Queue.clear(transport.inbound))).toEqual([])
  })

  it('saves resume tokens at the limit and rejects longer tokens', async () => {
    for (const length of [256, 257]) {
      const socket = new SocketDouble()
      const saved: Array<string> = []
      const transport = await makeAuthenticatedTransport(socket, {
        playerId: 'alice', loadToken: () => undefined, saveToken: (token) => saved.push(token),
      })
      socket.emit('open', undefined)
      socket.emit('message', { data: 'queued' })
      socket.emit('message', { data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'x'.repeat(length) }) })
      expect(transport.state()).toBe(length === 256 ? 'open' : 'closed')
      expect(saved).toEqual(length === 256 ? ['x'.repeat(256)] : [])
      expect(await Effect.runPromise(Queue.clear(transport.inbound))).toEqual(length === 256 ? ['queued'] : [])
    }
  })

  it('does not save authentication after an oversized frame closes the connection', async () => {
    const socket = new SocketDouble()
    const saved: Array<string> = []
    const transport = await makeAuthenticatedTransport(socket, {
      playerId: 'alice', loadToken: () => undefined, saveToken: (token) => saved.push(token),
    })
    socket.emit('open', undefined)
    socket.emit('message', { data: 'x'.repeat(1_048_577) })
    socket.emit('message', { data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'test' }) })
    expect(transport.state()).toBe('closed')
    expect(saved).toEqual([])
    expect(await Effect.runPromise(Queue.clear(transport.inbound))).toEqual([])
  })

  it('fails before open without buffering a frame', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)

    const result = await Effect.runPromise(matchResult(transport.send('early' as WireText)))
    expect(result._tag === 'Left').toBe(true)
    if (result._tag === 'Left') expect(result.left).toMatchObject({ reason: 'not-connected' })
    expect(socket.sent).toEqual([])

    socket.emit('open', undefined)
    await Effect.runPromise(transport.send('live' as WireText))
    expect(socket.sent).toEqual(['live'])
    expect(transport.state()).toBe('open')
    expect(transport.isAuthenticated()).toBe(true)
  })

  it('does not send a frame while the socket is connecting', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    const result = await Effect.runPromise(matchResult(transport.send('cancelled' as WireText)))
    expect(result._tag === 'Left').toBe(true)
    socket.emit('open', undefined)
    await Effect.runPromise(transport.send('live' as WireText))

    expect(socket.sent).toEqual(['live'])
    expect(socket.listenerCount()).toBe(4)
  })

  it('authenticates on open and gates normal sends until resume is accepted', async () => {
    const socket = new SocketDouble()
    const saved: Array<string> = []
    const transport = await makeAuthenticatedTransport(socket, {
      playerId: 'alice',
      loadToken: () => 'old-token',
      saveToken: (token) => saved.push(token),
    })

    const beforeOpen = await Effect.runPromise(matchResult(transport.send('normal-frame' as WireText)))
    expect(beforeOpen._tag === 'Left').toBe(true)
    expect(transport.isAuthenticated()).toBe(false)

    socket.emit('open', undefined)
    expect(socket.sent).toEqual([
      JSON.stringify({ _tag: 'PlayerResume', player: 'alice', token: 'old-token' }),
    ])

    const beforeResume = await Effect.runPromise(matchResult(transport.send('normal-frame' as WireText)))
    expect(beforeResume._tag === 'Left').toBe(true)
    expect(transport.isAuthenticated()).toBe(false)

    socket.emit('message', {
      data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'new-token' }),
    })
    expect(transport.isAuthenticated()).toBe(true)
    await Effect.runPromise(transport.send('normal-frame' as WireText))

    expect(socket.sent).toEqual([
      JSON.stringify({ _tag: 'PlayerResume', player: 'alice', token: 'old-token' }),
      'normal-frame',
    ])
    expect(saved).toEqual(['new-token'])
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.inbound)))).toEqual([])
  })

  it('omits an unavailable resume token while preserving unauthenticated compatibility', async () => {
    const authenticatedSocket = new SocketDouble()
    await makeAuthenticatedTransport(authenticatedSocket, {
      playerId: 'alice',
      loadToken: () => undefined,
      saveToken: () => undefined,
    })
    authenticatedSocket.emit('open', undefined)
    expect(authenticatedSocket.sent).toEqual([
      JSON.stringify({ _tag: 'PlayerResume', player: 'alice' }),
    ])

    const plainSocket = new SocketDouble()
    const plain = await makeTransport(plainSocket)
    plainSocket.emit('open', undefined)
    await Effect.runPromise(plain.send('plain' as WireText))
    expect(plainSocket.sent).toEqual(['plain'])
  })

  it('uses a registration token only when no reconnect token exists and clears it after acceptance', async () => {
    const registrationSocket = new SocketDouble()
    const registrationEvents: Array<string> = []
    const registrationTransport = await makeAuthenticatedTransport(registrationSocket, {
      playerId: 'legacy-alice',
      loadToken: () => undefined,
      saveToken: (token) => registrationEvents.push(`saved:${token}`),
      loadRegistrationToken: () => 'one-time-registration',
      clearRegistrationToken: () => registrationEvents.push('cleared'),
    })

    registrationSocket.emit('open', undefined)
    expect(registrationSocket.sent).toEqual([
      JSON.stringify({
        _tag: 'PlayerResume',
        player: 'legacy-alice',
        registrationToken: 'one-time-registration',
      }),
    ])
    registrationSocket.emit('message', {
      data: JSON.stringify({
        _tag: 'PlayerResumeAccepted',
        player: 'legacy-alice',
        token: 'reconnect-token',
      }),
    })

    expect(registrationEvents).toEqual(['saved:reconnect-token', 'cleared'])
    expect(registrationTransport.state()).toBe('open')

    const reconnectSocket = new SocketDouble()
    let registrationLoads = 0
    let registrationClears = 0
    await makeAuthenticatedTransport(reconnectSocket, {
      playerId: 'alice',
      loadToken: () => 'existing-reconnect-token',
      saveToken: () => undefined,
      loadRegistrationToken: () => {
        registrationLoads += 1
        return 'must-not-be-sent'
      },
      clearRegistrationToken: () => {
        registrationClears += 1
      },
    })
    reconnectSocket.emit('open', undefined)
    reconnectSocket.emit('message', {
      data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'rotated' }),
    })

    expect(reconnectSocket.sent).toEqual([
      JSON.stringify({
        _tag: 'PlayerResume',
        player: 'alice',
        token: 'existing-reconnect-token',
      }),
    ])
    expect(registrationLoads).toBe(0)
    expect(registrationClears).toBe(0)
  })

  it('keeps the registration token when saving the accepted reconnect token fails', async () => {
    const socket = new SocketDouble()
    let cleared = false
    const transport = await makeAuthenticatedTransport(socket, {
      playerId: 'legacy-alice',
      loadToken: () => undefined,
      saveToken: () => {
        throw new Error('storage unavailable')
      },
      loadRegistrationToken: () => 'one-time-registration',
      clearRegistrationToken: () => {
        cleared = true
      },
    })

    socket.emit('open', undefined)
    socket.emit('message', {
      data: JSON.stringify({
        _tag: 'PlayerResumeAccepted',
        player: 'legacy-alice',
        token: 'reconnect-token',
      }),
    })

    const result = await Effect.runPromise(matchResult(transport.send('blocked' as WireText)))
    expect(result._tag === 'Left').toBe(true)
    expect(cleared).toBe(false)
    expect(transport.state()).toBe('closed')
  })

  it('rejects malformed or mismatched resume acceptance without saving a token', async () => {
    for (const response of [
      { _tag: 'PlayerResumeAccepted', player: 'bob', token: 'stolen' },
      { _tag: 'PlayerResumeAccepted', player: 'alice', token: 'new', extra: true },
    ]) {
      const socket = new SocketDouble()
      const saved: Array<string> = []
      const transport = await makeAuthenticatedTransport(socket, {
        playerId: 'alice',
        loadToken: () => undefined,
        saveToken: (token) => saved.push(token),
      })
      socket.emit('open', undefined)
      socket.emit('message', { data: JSON.stringify(response) })

      const result = await Effect.runPromise(matchResult(transport.send('blocked' as WireText)))
      expect(result._tag === 'Left').toBe(true)
      expect(saved).toEqual([])
      expect(transport.state()).toBe('closed')
      expect(socket.sent).toEqual([JSON.stringify({ _tag: 'PlayerResume', player: 'alice' })])
    }
  })

  it('consumes duplicate resume acceptance without saving or forwarding it again', async () => {
    const socket = new SocketDouble()
    const saved: Array<string> = []
    const transport = await makeAuthenticatedTransport(socket, {
      playerId: 'alice',
      loadToken: () => undefined,
      saveToken: (token) => saved.push(token),
    })
    socket.emit('open', undefined)
    socket.emit('message', {
      data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'first' }),
    })
    socket.emit('message', {
      data: JSON.stringify({ _tag: 'PlayerResumeAccepted', player: 'alice', token: 'second' }),
    })

    expect(saved).toEqual(['first'])
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.inbound)))).toEqual([])
  })

  it('fails sends after close, error, or resume setup failure', async () => {
    for (const failure of ['close', 'error', 'load-token'] as const) {
      const socket = new SocketDouble()
      const transport = await makeAuthenticatedTransport(socket, {
        playerId: 'alice',
        loadToken: () => {
          if (failure === 'load-token') throw new Error('storage unavailable')
          return undefined
        },
        saveToken: () => undefined,
      })

      socket.emit('open', undefined)
      if (failure === 'close') socket.emit('close', { code: 1006, reason: 'peer vanished' })
      if (failure === 'error') socket.emit('error', new Error('network'))

      const result = await Effect.runPromise(matchResult(transport.send('blocked' as WireText)))
      expect(result._tag === 'Left').toBe(true)
      expect(transport.state()).toBe('closed')
      expect(socket.listenerCount()).toBe(0)
    }
  })

  it('preserves ordered frames for every inbound queue beyond configured capacity', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket, 2)
    socket.emit('open', undefined)

    const sleepFrames = [1, 2, 3].map((revision) => ({
      _tag: 'SleepEvents',
      revision,
      events: [],
    }))
    const witherFrames = [1, 2, 3].map((revision) => ({
      _tag: 'WitherCommandResult',
      requestId: `request-${revision}`,
      accepted: true,
      revision,
    }))
    const playerDamageFrames = [
      {
        _tag: 'PlayerDamageCommand',
        commandId: 'damage-1',
        player: 'alice',
        world: 'world',
        expectedRevision: 1,
        amount: 2,
      },
      {
        _tag: 'PlayerDamageCommandResult',
        commandId: 'damage-1',
        accepted: true,
        revision: 2,
      },
    ] as const
    const craftingFrames = [
      {
        _tag: 'CraftingCommand',
        commandId: 'craft-1',
        player: 'alice',
        world: 'world',
        expectedRevision: 1,
        grid: { width: 2, height: 2, cells: ['oak_log', null, null, null] },
      },
      {
        _tag: 'CraftingCommandResult',
        commandId: 'craft-1',
        accepted: true,
        revision: 2,
      },
    ] as const

    socket.emit('message', { data: 'first' })
    socket.emit('message', { data: JSON.stringify(sleepFrames[0]) })
    socket.emit('message', { data: JSON.stringify(witherFrames[0]) })
    socket.emit('message', { data: new Uint8Array([1, 2]) })
    socket.emit('message', { data: 'second' })
    socket.emit('message', { data: JSON.stringify(sleepFrames[1]) })
    socket.emit('message', { data: JSON.stringify(witherFrames[1]) })
    socket.emit('message', { data: JSON.stringify(playerDamageFrames[0]) })
    socket.emit('message', { data: 'third' })
    socket.emit('message', { data: JSON.stringify(sleepFrames[2]) })
    socket.emit('message', { data: JSON.stringify(witherFrames[2]) })
    socket.emit('message', { data: JSON.stringify(playerDamageFrames[1]) })
    socket.emit('message', { data: JSON.stringify(craftingFrames[0]) })
    socket.emit('message', { data: JSON.stringify(craftingFrames[1]) })

    expect(Array.from(await Effect.runPromise(Queue.clear(transport.inbound)))).toEqual([
      'first',
      'second',
      'third',
    ])
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.sleepInbound)))).toEqual(
      sleepFrames,
    )
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.witherInbound)))).toEqual(
      witherFrames,
    )
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.playerDamageInbound)))).toEqual(
      playerDamageFrames,
    )
    expect(Array.from(await Effect.runPromise(Queue.clear(transport.craftingInbound)))).toEqual(
      craftingFrames,
    )
  })

  it('fails sends before and after the peer closes', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    const beforeOpen = await Effect.runPromise(matchResult(transport.send('pending' as WireText)))
    expect(beforeOpen._tag === 'Left').toBe(true)

    socket.emit('open', undefined)
    await Effect.runPromise(transport.send('live' as WireText))
    socket.emit('close', { code: 1006, reason: 'peer vanished' })
    const afterClose = await Effect.runPromise(matchResult(transport.send('later' as WireText)))

    expect(afterClose._tag === 'Left').toBe(true)
    if (afterClose._tag === 'Left') expect(afterClose.left).toMatchObject({ reason: 'closed' })
    expect(transport.state()).toBe('closed')
    expect(socket.listenerCount()).toBe(0)
  })

  it('closes on socket errors and turns send exceptions into TransportError', async () => {
    const erroredSocket = new SocketDouble()
    const errored = await makeTransport(erroredSocket)
    erroredSocket.emit('open', undefined)
    erroredSocket.emit('error', new Error('network'))

    const errorResult = await Effect.runPromise(matchResult(errored.send('after-error' as WireText)))
    expect(errorResult._tag === 'Left').toBe(true)
    if (errorResult._tag === 'Left') {
      expect(errorResult.left).toBeInstanceOf(TransportError)
      expect(errorResult.left.reason).toBe('send-failed')
    }

    const throwingSocket = new SocketDouble()
    const throwing = await makeTransport(throwingSocket)
    throwingSocket.emit('open', undefined)
    const command = {
      _tag: 'PlayerDamageCommand' as const,
      commandId: 'damage-send',
      player: 'alice',
      world: 'world',
      expectedRevision: 0,
      amount: 1,
    }
    await Effect.runPromise(throwing.sendPlayerDamage(command))
    const witherCommand = {
      _tag: 'DamageWither' as const,
      actor: 'alice',
      requestId: 'wither-send',
      expectedRevision: 3,
      id: 'wither-1',
      amount: 4,
      kind: 'melee' as const,
    }
    await Effect.runPromise(throwing.sendWither(witherCommand))
    expect(throwingSocket.sent).toEqual([JSON.stringify(command), JSON.stringify({ _tag: 'WitherCommand', command: witherCommand })])
    throwingSocket.sendFailure = new Error('write rejected')
    const sendResult = await Effect.runPromise(matchResult(throwing.send('frame' as WireText)))
    expect(sendResult._tag === 'Left').toBe(true)
    if (sendResult._tag === 'Left') expect(sendResult.left.reason).toBe('send-failed')
    expect(throwing.state()).toBe('closed')
  })

  it('disposes idempotently, closes the socket, shuts down inbound, and removes listeners', async () => {
    const socket = new SocketDouble()
    const transport = await makeTransport(socket)
    socket.emit('open', undefined)

    await Effect.runPromise(transport.close)
    await Effect.runPromise(transport.close)

    expect(socket.closes).toEqual([[1000, 'transport disposed']])
    expect(socket.listenerCount()).toBe(0)
    expect(transport.state()).toBe('closed')
    expect(transport.inbound.state._tag).toBe('Done')
    expect(transport.playerDamageInbound.state._tag).toBe('Done')
    expect(transport.craftingInbound.state._tag).toBe('Done')
  })

  it('reports construction and invalid capacity failures as typed errors', async () => {
    const construction = await Effect.runPromise(
      matchResult(
        makeBrowserWebSocketTransport({
          url: 'ws://example.test/world',
          socketFactory: () => {
            throw new Error('constructor rejected URL')
          },
        }),
      ),
    )
    const capacity = await Effect.runPromise(
      matchResult(
        makeBrowserWebSocketTransport({
          url: 'ws://example.test/world',
          socketFactory: () => new SocketDouble(),
          inboundCapacity: 0,
        }),
      ),
    )

    expect(construction._tag === 'Left').toBe(true)
    expect(capacity._tag === 'Left').toBe(true)
    if (construction._tag === 'Left') expect(construction.left).toBeInstanceOf(TransportError)
    if (capacity._tag === 'Left') expect(capacity.left).toBeInstanceOf(TransportError)
  })
})

describe('browser websocket heartbeat', () => {
  const connect = async () => {
    const socket = new SocketDouble()
    let at = 0
    const transport = await Effect.runPromise(
      makeBrowserWebSocketTransport({ url: 'ws://example.test/world', socketFactory: () => socket, now: () => at }),
    )
    const advance = (to: number): number | undefined => {
      at = to
      return transport.heartbeat()
    }
    const pong = (nonce: number): void => socket.emit('message', { data: Result.getOrThrow(encodeFrame({ _tag: 'Pong', nonce })) })
    socket.emit('open', undefined)
    return { socket, transport, advance, pong }
  }

  it('measures the response time and keeps one ping in flight', async () => {
    const { socket, advance, pong } = await connect()

    advance(1000)
    advance(1040)
    expect(socket.sent).toHaveLength(1)
    pong(0)

    expect(advance(1500)).toBe(40)
    expect(socket.sent).toHaveLength(1)
  })

  it('reports the growing wait and closes after fifteen silent seconds', async () => {
    const { socket, transport, advance } = await connect()

    advance(1000)
    expect(advance(8000)).toBe(7000)
    expect(transport.state()).toBe('open')
    advance(16_000)

    expect(transport.state()).toBe('closed')
    expect(socket.closes).toEqual([[4000, 'no response']])
  })
})
