import { encodeFrame } from '@nerima-games/mx-multiplayer'
import { Effect, Result } from 'effect'
import type { MultiplayerConnectionResult } from '../multiplayer-client'

type Multiplayer = Extract<MultiplayerConnectionResult, { readonly status: 'started' }>['multiplayer']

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
