import { WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'
import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { hasJoinedAtBoot, joinHostForWorldSeed } from '../apps/web/entrypoints/host-multiplayer'

type Connection = Parameters<typeof joinHostForWorldSeed>[0]

const world = WorldId.make('overworld')

const snapshot = (seed: number) => ({ _tag: 'WorldSnapshot', seed }) as unknown as NetworkMessage
const move = { _tag: 'PlayerMove' } as unknown as NetworkMessage

const makeConnection = (options: {
  readonly state: () => 'closed' | 'connecting' | 'open'
  readonly inbound: Array<ReadonlyArray<NetworkMessage>>
}) => {
  const events: Array<string> = []
  const multiplayer = {
    query: { player: 'alice', name: 'Alice' },
    transport: {
      state: options.state,
      isAuthenticated: () => true,
      close: Effect.sync(() => { events.push('close') }),
    },
    host: {
      transitionConnection: () => Effect.sync(() => { events.push('transition') }),
      enqueueOutbound: (message: { readonly _tag: string }) => Effect.sync(() => { events.push(message._tag) }),
      drainInbound: Effect.sync(() => options.inbound.shift() ?? []),
    },
  }
  const stage = { run: () => Effect.void }
  const connection = {
    status: 'started',
    multiplayer,
    multiplayerInboundStage: stage,
    multiplayerOutboundStage: stage,
  } as unknown as Connection
  return { connection, multiplayer, events }
}

describe('joinHostForWorldSeed', () => {
  it('returns at once without a seed when there is no multiplayer connection', async () => {
    const failBoot = vi.fn()
    const connection = { status: 'started', multiplayer: undefined } as unknown as Connection
    expect(await joinHostForWorldSeed(connection, world, failBoot, 50)).toEqual({ seed: undefined, pending: [] })
    expect(failBoot).not.toHaveBeenCalled()
  })

  it('joins once and returns the seed with every message received up to it, in order', async () => {
    const failBoot = vi.fn()
    const { connection, multiplayer, events } = makeConnection({
      state: () => 'open',
      inbound: [[move], [snapshot(99)]],
    })
    const handshake = await joinHostForWorldSeed(connection, world, failBoot, 5_000)
    expect(handshake?.seed).toBe(99)
    expect(handshake?.pending).toEqual([move, snapshot(99)])
    expect(events).toEqual(['transition', 'PlayerJoin'])
    expect(hasJoinedAtBoot(multiplayer)).toBe(true)
    expect(failBoot).not.toHaveBeenCalled()
  })

  it('closes the connection and fails boot once when the server sends no seed in time', async () => {
    const failBoot = vi.fn()
    const { connection, events } = makeConnection({ state: () => 'open', inbound: [] })
    expect(await joinHostForWorldSeed(connection, world, failBoot, 60)).toBeUndefined()
    expect(failBoot).toHaveBeenCalledTimes(1)
    expect(failBoot.mock.calls[0]?.[0]).toContain('did not send its world seed')
    expect(events.filter((event) => event === 'close')).toHaveLength(1)
  })

  it('fails boot at once when the connection closes while waiting', async () => {
    const failBoot = vi.fn()
    let polls = 0
    const { connection } = makeConnection({
      state: () => { polls += 1; return polls > 2 ? 'closed' : 'open' },
      inbound: [],
    })
    const started = performance.now()
    expect(await joinHostForWorldSeed(connection, world, failBoot, 5_000)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(failBoot).toHaveBeenCalledTimes(1)
    expect(failBoot.mock.calls[0]?.[0]).toContain('closed')
  })
})
