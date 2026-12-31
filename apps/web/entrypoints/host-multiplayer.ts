import type { HostBootFailure } from './host-boot'
import { encodeFrame, WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { Effect, Result } from 'effect'
import { BrowserClockLayer } from '../clock'
import { connectMultiplayer, type MultiplayerConnectionResult } from '../multiplayer-client'

type Started = Extract<MultiplayerConnectionResult, { readonly status: 'started' }>
type Multiplayer = Started['multiplayer']

const WORLD_SEED_TIMEOUT_MS = 10_000
const WORLD_SEED_POLL_MS = 25

export const connectHostMultiplayer = async (
  sessionId: string,
  search: string,
  failBoot: HostBootFailure,
): Promise<Extract<MultiplayerConnectionResult, { readonly status: 'started' }> | undefined> => {
  const connection = await Effect.runPromise(connectMultiplayer({
    sessionId,
    search,
    href: window.location.href,
    getSessionStorage: () => window.sessionStorage,
    getLocalStorage: () => window.localStorage,
    failBoot,
  }))
  return connection.status === 'failed' ? undefined : connection
}

export const leaveHostMultiplayer = (multiplayer: Multiplayer): Promise<void> => {
  if (multiplayer === undefined) return Promise.resolve()
  const leave = encodeFrame({
    _tag: 'PlayerLeave',
    player: multiplayer.query.player,
  })
  const close = multiplayer.transport.state() === 'open' && Result.isSuccess(leave)
    ? multiplayer.transport.send(leave.success).pipe(
        Effect.matchEffect({ onFailure: () => Effect.void, onSuccess: () => Effect.void }),
        Effect.andThen(multiplayer.transport.close),
      )
    : multiplayer.transport.close
  return Effect.runPromise(close)
}

export type HostWorldHandshake = {
  /** The server's world seed, or `undefined` when the host is not connected to a server. */
  readonly seed: number | undefined
  /** Everything received while waiting, in order, to be applied once the world exists. */
  readonly pending: ReadonlyArray<NetworkMessage>
}

const seedOf = (message: NetworkMessage): number | undefined =>
  message._tag === 'WorldInfo' || message._tag === 'WorldSnapshot' ? message.seed : undefined

/**
 * The server ignores the position a `PlayerJoin` carries: it places the player
 * at its stored position or its own spawn and replies with that in `PlayerMove`.
 */
const PROVISIONAL_JOIN_AT = { x: 0, y: 64, z: 0 }

const joinedAtBoot = new WeakSet<object>()

/** True once boot has sent this connection's `PlayerJoin`; the tick must not send another. */
export const hasJoinedAtBoot = (multiplayer: object): boolean => joinedAtBoot.has(multiplayer)

export const markJoinedAtBoot = (multiplayer: object): void => { joinedAtBoot.add(multiplayer) }

/**
 * Joins the server before the world exists and waits for the `WorldSnapshot`
 * that carries the server's seed, so the world can be generated from it. The
 * frame loop has not started, so the inbound and outbound stages are run here.
 * The tick's join step skips a connection marked by `hasJoinedAtBoot`. A
 * connection that closes, or a server that stays silent past `timeoutMs`,
 * fails boot; a silent server's connection is closed first.
 */
export const joinHostForWorldSeed = async (
  connection: Started,
  world: WorldId,
  failBoot: HostBootFailure,
  timeoutMs: number = WORLD_SEED_TIMEOUT_MS,
): Promise<HostWorldHandshake | undefined> => {
  const { multiplayer, multiplayerInboundStage, multiplayerOutboundStage } = connection
  if (multiplayer === undefined || multiplayerInboundStage === undefined || multiplayerOutboundStage === undefined) {
    return { seed: undefined, pending: [] }
  }
  const pending: Array<NetworkMessage> = []
  const deadline = performance.now() + timeoutMs
  let joined = false
  for (;;) {
    if (!joined && multiplayer.transport.state() === 'open' && multiplayer.transport.isAuthenticated()) {
      await Effect.runPromise(multiplayer.host.transitionConnection({
        _tag: 'HandshakeSucceeded',
        player: multiplayer.query.player,
        world,
      }))
      await Effect.runPromise(multiplayer.host.enqueueOutbound({
        _tag: 'PlayerJoin',
        player: multiplayer.query.player,
        name: multiplayer.query.name,
        at: PROVISIONAL_JOIN_AT,
      }))
      joined = true
      markJoinedAtBoot(multiplayer)
    }
    await Effect.runPromise(multiplayerOutboundStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer)))
    await Effect.runPromise(multiplayerInboundStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer)))
    pending.push(...await Effect.runPromise(multiplayer.host.drainInbound))
    const seed = pending.map(seedOf).find((value) => value !== undefined)
    if (seed !== undefined) return { seed, pending }
    if (multiplayer.transport.state() === 'closed') {
      failBoot('the multiplayer connection closed before the server sent its world seed')
      return undefined
    }
    if (performance.now() >= deadline) {
      await Effect.runPromise(multiplayer.transport.close)
      failBoot('the multiplayer server did not send its world seed')
      return undefined
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, WORLD_SEED_POLL_MS) })
  }
}
