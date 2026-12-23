import { readFileSync } from 'node:fs'
import { Effect } from 'effect'
import { PlayerId } from '@nerima-games/mx-multiplayer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  makeMultiplayerChatCommand,
  setMultiplayerChatVisibility,
} from '../apps/web/multiplayer-client'
import { FakeElement } from './helpers/player-ui-runtime-harness'

const multiplayerClientSource = readFileSync(new URL('../apps/web/multiplayer-client.ts', import.meta.url), 'utf8')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('H4b multiplayer chat command path', () => {
  it('shows chat only when multiplayer is configured', () => {
    const chat = new FakeElement()
    const player = PlayerId.make('player-17')
    const multiplayer = {
      query: { player },
      host: { enqueueOutbound: () => Effect.succeed(undefined) },
    } as unknown as NonNullable<Parameters<typeof setMultiplayerChatVisibility>[1]>

    setMultiplayerChatVisibility(chat as unknown as HTMLElement, undefined)
    expect(chat.hidden).toBe(true)

    setMultiplayerChatVisibility(chat as unknown as HTMLElement, multiplayer)
    expect(chat.hidden).toBe(false)
  })

  it('builds a trimmed, capped chat command only after the handshake', () => {
    const multiplayer = { query: { player: PlayerId.make('player-17') } }

    expect(makeMultiplayerChatCommand(multiplayer, true, '  hello from the cave  ')).toEqual({
      _tag: 'Chat',
      player: 'player-17',
      text: 'hello from the cave',
    })
    expect(makeMultiplayerChatCommand(multiplayer, true, 'x'.repeat(300))?.text).toHaveLength(256)
    expect(makeMultiplayerChatCommand(multiplayer, false, 'hello')).toBeUndefined()
    expect(makeMultiplayerChatCommand(multiplayer, true, '   ')).toBeUndefined()
    expect(makeMultiplayerChatCommand(undefined, true, 'hello')).toBeUndefined()
  })

  it('sets chat visibility during multiplayer client startup', () => {
    const clientFactory = multiplayerClientSource.indexOf('export const createMultiplayerClient =')
    const setVisibility = multiplayerClientSource.indexOf(
      'setMultiplayerChatVisibility(clientContext.ui.multiplayerChat, clientContext.multiplayer)',
      clientFactory,
    )

    expect(clientFactory).toBeGreaterThanOrEqual(0)
    expect(setVisibility).toBeGreaterThan(clientFactory)
  })
})
