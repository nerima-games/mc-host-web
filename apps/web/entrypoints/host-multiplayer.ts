import type { HostBootFailure } from './host-boot'
import { encodeFrame } from '@nerima-games/mx-multiplayer'
import { Effect, Result } from 'effect'
import { connectMultiplayer, type MultiplayerConnectionResult } from '../multiplayer-client'

type Multiplayer = Extract<MultiplayerConnectionResult, { readonly status: 'started' }>['multiplayer']

export const connectHostMultiplayer = async (
  sessionId: string,
  failBoot: HostBootFailure,
): Promise<Extract<MultiplayerConnectionResult, { readonly status: 'started' }> | undefined> => {
  const connection = await connectMultiplayer({
    sessionId,
    search: window.location.search,
    href: window.location.href,
    getSessionStorage: () => window.sessionStorage,
    getLocalStorage: () => window.localStorage,
    failBoot,
  })
  return connection.status === 'failed' ? undefined : connection
}

export const leaveHostMultiplayer = (multiplayer: Multiplayer): void => {
  if (multiplayer === undefined) return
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
  void Effect.runPromise(close)
}
