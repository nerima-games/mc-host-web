// X-10: every client-to-server multiplayer message, sent six ways against a real mc-server.
// No browser and no QA surface: the spec speaks the wire protocol over `ws`.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { blockIdOf, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel'
import { expect, test } from '@playwright/test'
import { Option, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'
import { WebSocket } from 'ws'

const { encodeFrame } = await tsImport('@nerima-games/mx-multiplayer', import.meta.url) as typeof import('@nerima-games/mx-multiplayer')
const shared = await tsImport('@nerima-games/mc-server/shared', import.meta.url) as typeof import('@nerima-games/mc-server/shared')

const WORLD = 'overworld'
const REPLY_TIMEOUT_MS = 5_000

type Message = { readonly _tag: string; readonly [key: string]: unknown }

const wire = (message: Record<string, unknown>): string => {
  const encoded = encodeFrame(message as unknown as Parameters<typeof encodeFrame>[0])
  if (encoded._tag === 'Failure') throw encoded.failure
  return encoded.success
}

const resume = (player: string): string => JSON.stringify({ _tag: 'PlayerResume', player })
const join_ = (player: string): string => wire({ _tag: 'PlayerJoin', player, name: player, at: { x: 0, y: 64, z: 0 } })

let pingNonce = 0

class Client {
  private readonly inbox: Message[] = []
  private waiter: (() => void) | undefined
  closeCode: number | undefined

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data: Buffer) => {
      const frame = JSON.parse(data.toString()) as Message & { readonly message?: Message }
      this.inbox.push(frame.message ?? frame)
      this.waiter?.()
    })
    socket.on('close', (code) => {
      this.closeCode = code
      this.waiter?.()
    })
    socket.on('error', () => this.waiter?.())
  }

  static async open(url: string): Promise<Client> {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    return new Client(socket)
  }

  static async joined(url: string, player: string): Promise<Client> {
    const client = await Client.open(url)
    client.send(resume(player))
    await client.until((message) => message._tag === 'PlayerResumeAccepted')
    client.send(join_(player))
    const received = await client.barrier()
    expect(received.map((message) => message._tag), `${player} joins`).toContain('AuthoritativeSnapshot')
    return client
  }

  send(frame: string): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(frame)
  }

  /** Messages up to and including the first that matches, or all of them once the socket closes. */
  async until(matches: (message: Message) => boolean): Promise<Message[]> {
    const seen: Message[] = []
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      this.waiter?.()
    }, REPLY_TIMEOUT_MS)
    try {
      for (;;) {
        while (this.inbox.length > 0) {
          const message = this.inbox.shift()!
          seen.push(message)
          if (matches(message)) return seen
        }
        if (this.closeCode !== undefined) return seen
        if (expired) throw new Error(`no expected reply; received ${seen.map((message) => message._tag).join(', ') || 'nothing'}`)
        await new Promise<void>((resolve) => {
          this.waiter = resolve
        })
      }
    } finally {
      clearTimeout(timer)
      this.waiter = undefined
    }
  }

  /**
   * Everything the server sent for the frames already written. The server handles one
   * connection's frames in order, so the Pong follows all of their replies.
   */
  async barrier(): Promise<Message[]> {
    pingNonce += 1
    const nonce = pingNonce
    this.send(wire({ _tag: 'Ping', nonce }))
    const seen = await this.until((message) => message._tag === 'Pong' && message['nonce'] === nonce)
    return seen.filter((message) => !(message._tag === 'Pong' && message['nonce'] === nonce))
  }

  async authoritative(): Promise<Message> {
    this.send(wire({ _tag: 'AuthoritativeResyncRequest', world: WORLD }))
    const snapshot = (await this.barrier()).find((message) => message._tag === 'AuthoritativeSnapshot')
    if (snapshot === undefined) throw new Error('resync returned no AuthoritativeSnapshot')
    return snapshot
  }

  async revision(): Promise<number> {
    return Number((await this.authoritative())['revision'])
  }

  close(): void {
    this.socket.terminate()
  }
}

type Stage = {
  readonly url: string
  /** The sender whose messages are under test. */
  readonly alice: Client
  /** A second player in the same world, observing. */
  readonly bob: Client
}

const startServer = (stateFile: string): Promise<{ child: ChildProcess; url: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(join(process.cwd(), 'node_modules/.bin/mc-server'), [
      '--host', '127.0.0.1', '--port', '0', '--world', WORLD, '--seed', '0', '--state-file', stateFile,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    const timeout = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`mc-server start timed out: ${stderr}`))
    }, 20_000)
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.once('exit', (code) => {
      clearTimeout(timeout)
      reject(new Error(`mc-server exited with ${String(code)}: ${stderr}`))
    })
    child.stdout.on('data', (chunk: Buffer) => {
      const match = /listening on (ws:\/\/\S+)/.exec(chunk.toString())
      if (match?.[1] === undefined) return
      clearTimeout(timeout)
      resolve({ child, url: match[1] })
    })
  })

const stopServer = (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000)
    child.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

/** A fresh server per variant, so no variant sees the state another left. */
const onStage = async (run: (stage: Stage) => Promise<void>): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'mc-x10-'))
  const server = await startServer(join(directory, 'state.json'))
  const clients: Client[] = []
  try {
    clients.push(await Client.joined(server.url, 'alice'))
    clients.push(await Client.joined(server.url, 'bob'))
    const [alice, bob] = clients as [Client, Client]
    await alice.barrier()
    await run({ url: server.url, alice, bob })
    const probe = await Client.joined(server.url, 'probe')
    clients.push(probe)
    expect(server.child.exitCode, 'the server is still running').toBeNull()
  } finally {
    for (const client of clients) client.close()
    await stopServer(server.child)
    await rm(directory, { recursive: true, force: true })
  }
}

const VARIANTS = ['normal', 'invalid', 'duplicate', 'reordered', 'delayed', 'spoofed'] as const
type Variant = (typeof VARIANTS)[number]
type Scenarios = Record<Variant, (stage: Stage) => Promise<void>>

const declare = (tag: string, scenarios: Scenarios): void => {
  test(`X-10 ${tag}`, { tag: '@catalog:t3/X-10' }, async () => {
    test.info().annotations.push({ type: 'qa-state-changes', description: '0' })
    for (const variant of VARIANTS) {
      await test.step(variant, () => onStage(scenarios[variant]))
    }
  })
}

// ---------------------------------------------------------------------------
// Commands that carry an id and the revision they were decided against
// ---------------------------------------------------------------------------

type Header = { readonly id: string; readonly revision: number; readonly player: string }

const replyId = (message: Message): unknown =>
  message['commandId'] ?? message['requestId'] ?? (message['result'] as Record<string, unknown> | undefined)?.['requestId']

const isAccepted = (message: Message): boolean =>
  message._tag.endsWith('Accepted')
  || message['accepted'] === true
  || (message['result'] as Record<string, unknown> | undefined)?.['accepted'] === true

const repliesTo = (messages: readonly Message[], id: string): Message[] => messages.filter((message) => replyId(message) === id)

/** Replaces every `expectedRevision` in the frame with a value no schema admits. */
const corrupt = (frame: string): string => {
  let changed = 0
  const text = JSON.stringify(JSON.parse(frame), (key, value: unknown) => {
    if (key !== 'expectedRevision') return value
    changed += 1
    return 'not-a-revision'
  })
  if (changed === 0) throw new Error(`frame has no expectedRevision: ${frame}`)
  return text
}

type CommandKind = {
  readonly tag: string
  readonly frame: (header: Header) => string
  /** The revision the server compares `expectedRevision` with. */
  readonly revisionOf?: (client: Client) => Promise<number>
  /** Moves that revision forward through another player. */
  readonly advance?: (stage: Stage) => Promise<void>
}

const advanceWorld = async ({ bob }: Stage): Promise<void> => {
  const before = await bob.revision()
  bob.send(wire({
    _tag: 'WorldTimeWeatherCommand', commandId: 'advance', expectedRevision: before, player: 'bob', world: WORLD,
    action: { _tag: 'set-time', timeOfDay: 1_234 },
  }))
  await bob.barrier()
  expect(await bob.revision(), 'another player moved the world revision').toBeGreaterThan(before)
}

const declareCommand = ({ tag, frame, revisionOf = (client) => client.revision(), advance = advanceWorld }: CommandKind): void => {
  declare(tag, {
    normal: async (stage) => {
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice' }))
      const replies = repliesTo(await stage.alice.barrier(), 'c1')
      expect.soft(stage.alice.closeCode, `${tag}: a well-formed frame keeps the connection`).toBeUndefined()
      expect.soft(replies.length, `${tag}: at most one result`).toBeLessThanOrEqual(1)
    },
    invalid: async (stage) => {
      const before = await stage.bob.authoritative()
      stage.alice.send(corrupt(frame({ id: 'c1', revision: Number(before['revision']), player: 'alice' })))
      const replies = stage.alice.closeCode === undefined ? repliesTo(await stage.alice.barrier(), 'c1') : []
      expect.soft(replies.filter(isAccepted), `${tag}: a malformed command is not accepted`).toEqual([])
      expect.soft(await stage.bob.authoritative(), `${tag}: a malformed command changes nothing`).toEqual(before)
    },
    duplicate: async (stage) => {
      const revision = await revisionOf(stage.alice)
      const world = await stage.bob.revision()
      const once = frame({ id: 'c1', revision, player: 'alice' })
      stage.alice.send(once)
      stage.alice.send(once)
      const accepted = repliesTo(await stage.alice.barrier(), 'c1').filter(isAccepted)
      expect.soft(new Set(accepted.map((reply) => JSON.stringify(reply))).size, `${tag}: one distinct acceptance`).toBeLessThanOrEqual(1)
      expect.soft(await stage.bob.revision(), `${tag}: applied at most once`).toBeLessThanOrEqual(world + 1)
    },
    reordered: async (stage) => {
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'later', revision: revision + 1, player: 'alice' }))
      stage.alice.send(frame({ id: 'earlier', revision, player: 'alice' }))
      const messages = await stage.alice.barrier()
      expect.soft(repliesTo(messages, 'later').filter(isAccepted), `${tag}: a command from the future is refused`).toEqual([])
      expect.soft(stage.alice.closeCode, `${tag}: overtaking keeps the connection`).toBeUndefined()
    },
    delayed: async (stage) => {
      const revision = await revisionOf(stage.alice)
      await advance(stage)
      await stage.alice.barrier()
      const before = await stage.bob.authoritative()
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice' }))
      expect.soft(repliesTo(await stage.alice.barrier(), 'c1').filter(isAccepted), `${tag}: a stale command is refused`).toEqual([])
      expect.soft(await stage.bob.authoritative(), `${tag}: a stale command changes nothing`).toEqual(before)
    },
    spoofed: async (stage) => {
      const revision = await revisionOf(stage.alice)
      const before = await stage.alice.authoritative()
      stage.bob.send(frame({ id: 'c1', revision, player: 'alice' }))
      const replies = stage.bob.closeCode === undefined ? repliesTo(await stage.bob.barrier(), 'c1') : []
      expect.soft(replies.filter(isAccepted), `${tag}: another client cannot act as alice`).toEqual([])
      expect.soft(await stage.alice.authoritative(), `${tag}: alice is unchanged`).toEqual(before)
    },
  })
}

const AT = { x: 1, y: 64, z: 1 } as const

const authoritativeCommands: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['PlayerInventoryCommand', { action: { _tag: 'select-slot', slot: 1 } }],
  ['PlayerVitalsCommand', { action: { _tag: 'activity', activity: 'walk', amount: 1 } }],
  ['WorldTimeWeatherCommand', { action: { _tag: 'set-time', timeOfDay: 6_000 } }],
  ['ContainerCommand', { action: { _tag: 'open' }, containerId: 'probe' }],
  ['FurnaceCommand', {
    action: { _tag: 'move-item', count: 1, source: { _tag: 'player-slot', slot: 0 }, destination: { _tag: 'furnace-slot', slot: 'input' } },
    furnaceId: 'probe',
  }],
  ['VillagerTradeCommand', { action: 'execute-trade', offerId: 'probe', villagerId: 'probe' }],
  ['EntityAttackCommand', { entityId: 'probe', heldSlot: 0 }],
  ['EntityPickupCommand', { entityId: 'probe' }],
  ['BowUseCommand', { action: 'start' }],
  ['IgniteTntCommand', { at: AT }],
  ['EndPortalUseCommand', { portal: AT }],
  ['ThrowEyeOfEnderCommand', {}],
  ['InsertEyeIntoEndPortalFrameCommand', { frame: AT }],
  ['NetherPortalUseCommand', { portal: AT }],
  ['ToggleLeverCommand', { lever: AT }],
  ['EnderPearlCommand', {}],
  ['BucketUseCommand', {}],
  ['VehicleUseCommand', {}],
  ['FishingCommand', { action: 'cast' }],
  ['VehicleCommand', { action: 'mount', entityId: 'probe' }],
]

for (const [tag, payload] of authoritativeCommands) {
  declareCommand({
    tag,
    frame: ({ id, revision, player }) => wire({ _tag: tag, commandId: id, expectedRevision: revision, player, world: WORLD, ...payload }),
  })
}

type Encoder = (command: never) => string
const worldCommands: ReadonlyArray<readonly [string, Encoder, Record<string, unknown>]> = [
  ['CraftingCommand', shared.encodeCraftingCommand as Encoder, { grid: { width: 2, height: 2, cells: [null, null, null, null] } }],
  ['AnvilCommand', shared.encodeAnvilCommand as Encoder, { slot: 0, name: 'probe' }],
  ['EnchantingCommand', shared.encodeEnchantingCommand as Encoder, { slot: 0, offer: 0 }],
  ['BrewingCommand', shared.encodeBrewingCommand as Encoder, { action: { _tag: 'drink' }, at: AT }],
  ['PlayerDamageCommand', shared.encodePlayerDamageCommand as Encoder, {}],
]

for (const [tag, encode, payload] of worldCommands) {
  declareCommand({
    tag,
    frame: ({ id, revision, player }) =>
      encode({ _tag: tag, commandId: id, expectedRevision: revision, player, world: WORLD, ...payload } as never),
  })
}

declareCommand({
  tag: 'SummonWither',
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'WitherCommand',
    command: { _tag: 'SummonWither', actor: player, requestId: id, expectedRevision: revision, dimension: WORLD, position: AT },
  }),
})
declareCommand({
  tag: 'DamageWither',
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'WitherCommand',
    command: { _tag: 'DamageWither', actor: player, requestId: id, expectedRevision: revision, id: 'probe', amount: 1, kind: 'melee' },
  }),
})
declareCommand({
  tag: 'DamageEnderDragon',
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'EnderDragonCommand',
    command: { _tag: 'DamageEnderDragon', actor: player, requestId: id, expectedRevision: revision },
  }),
})

// Sleep has its own revision, sent to a player on join and moved by a player leaving.
const sleepRevisions = new WeakMap<Client, number>()
const sleepRevision = async (client: Client): Promise<number> => sleepRevisions.get(client) ?? 0
const advanceSleep = async ({ url, alice }: Stage): Promise<void> => {
  const carol = await Client.joined(url, 'carol')
  carol.send(wire({ _tag: 'PlayerLeave', player: 'carol' }))
  await carol.until(() => false)
  const events = (await alice.barrier()).filter((message) => message._tag === 'SleepEvents')
  expect(events.length, 'a leaving player moved the sleep revision').toBeGreaterThan(0)
  sleepRevisions.set(alice, Number(events.at(-1)!['revision']))
}

for (const tag of ['EnterSleep', 'LeaveSleep'] as const) {
  declareCommand({
    tag,
    revisionOf: sleepRevision,
    advance: advanceSleep,
    frame: ({ id, revision, player }) => JSON.stringify({
      _tag: 'SleepCommand',
      command: {
        _tag: tag, actor: player, session: player, requestId: id, expectedRevision: revision, clientTick: 1,
        ...(tag === 'EnterSleep' ? { bed: AT } : {}),
      },
    }),
  })
}

// ---------------------------------------------------------------------------
// Messages without a revision
// ---------------------------------------------------------------------------

const texts = (messages: readonly Message[]): unknown[] =>
  messages.filter((message) => message._tag === 'Chat').map((message) => message['text'])
const chat = (player: string, text: unknown): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'Chat', player, text: '' })), message: { _tag: 'Chat', player, text } })

declare('Chat', {
  normal: async ({ alice, bob }) => {
    alice.send(chat('alice', 'hello'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier())).toEqual(['hello'])
  },
  invalid: async ({ alice, bob }) => {
    alice.send(chat('alice', 5))
    await alice.until(() => false)
    expect.soft(alice.closeCode, 'a malformed frame closes the connection').toBe(1008)
    expect.soft(texts(await bob.barrier())).toEqual([])
  },
  duplicate: async ({ alice, bob }) => {
    alice.send(chat('alice', 'twice'))
    alice.send(chat('alice', 'twice'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier())).toEqual(['twice', 'twice'])
  },
  reordered: async ({ alice, bob }) => {
    alice.send(chat('alice', 'second'))
    alice.send(chat('alice', 'first'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier()), 'relayed in arrival order').toEqual(['second', 'first'])
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(chat('alice', 'late'))
    await stage.alice.barrier()
    expect.soft(texts(await stage.bob.barrier())).toEqual(['late'])
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(chat('alice', 'forged'))
    await bob.until(() => false)
    expect.soft(bob.closeCode, 'speaking as another player closes the connection').toBe(1008)
    expect.soft(texts(await alice.barrier())).toEqual([])
  },
})

const move = (player: string, x: unknown): string => {
  const frame = JSON.parse(wire({ _tag: 'PlayerMove', player, world: WORLD, at: { x: 0, y: 64, z: 0 }, facing: { yawRadians: 0, pitchRadians: 0 } })) as { message: { at: { x: unknown } } }
  frame.message.at.x = x
  return JSON.stringify(frame)
}
const positionOf = (snapshot: Message, player: string): unknown =>
  (snapshot['players'] as ReadonlyArray<{ player: string; at: unknown }> | undefined)?.find((entry) => entry.player === player)?.at
const worldSnapshotOf = async (url: string): Promise<Message> => {
  const observer = await Client.open(url)
  try {
    observer.send(resume('observer'))
    await observer.until((message) => message._tag === 'PlayerResumeAccepted')
    observer.send(join_('observer'))
    const snapshot = (await observer.barrier()).find((message) => message._tag === 'WorldSnapshot')
    if (snapshot === undefined) throw new Error('join returned no WorldSnapshot')
    return snapshot
  } finally {
    observer.close()
  }
}
const movesOf = (messages: readonly Message[], player: string): unknown[] => messages
  .filter((message) => message._tag === 'PlayerMove' && message['player'] === player)
  .map((message) => (message['at'] as { x: number }).x)

declare('PlayerMove', {
  normal: async ({ alice, bob }) => {
    alice.send(move('alice', 0.2))
    await alice.barrier()
    expect.soft(movesOf(await bob.barrier(), 'alice')).toContain(0.2)
  },
  invalid: async ({ url, alice }) => {
    const before = positionOf(await worldSnapshotOf(url), 'alice')
    alice.send(move('alice', 'far'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(before, 'the position before the frame was readable').toBeDefined()
  },
  duplicate: async ({ url, alice }) => {
    alice.send(move('alice', 0.2))
    alice.send(move('alice', 0.2))
    await alice.barrier()
    expect.soft(positionOf(await worldSnapshotOf(url), 'alice')).toMatchObject({ x: 0.2 })
  },
  reordered: async ({ url, alice }) => {
    alice.send(move('alice', 0.4))
    alice.send(move('alice', 0.2))
    await alice.barrier()
    expect.soft(positionOf(await worldSnapshotOf(url), 'alice'), 'the last arrival wins').toMatchObject({ x: 0.2 })
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(move('alice', 0.2))
    await stage.alice.barrier()
    expect.soft(positionOf(await worldSnapshotOf(stage.url), 'alice')).toMatchObject({ x: 0.2 })
  },
  spoofed: async ({ url, bob }) => {
    const before = positionOf(await worldSnapshotOf(url), 'alice')
    bob.send(move('alice', 0.4))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(positionOf(await worldSnapshotOf(url), 'alice')).toEqual(before)
  },
})

const stone = Option.getOrThrow(blockIdOf('stone'))
const STONE_STATE = Result.getOrThrow(Result.flatMap(defaultBlockState(stone), (values) => encodeBlockState(stone, values)))
/** An empty cell within reach of the spawn point. */
const CELL = { x: 2, y: 100, z: 2 } as const
const place = (player: string, at: object = CELL): string => wire({ _tag: 'BlockPlace', player, at, block: 'stone', state: STONE_STATE })
const breakBlock = (player: string, at: object = CELL): string => wire({ _tag: 'BlockBreak', player, at })
const rejections = (messages: readonly Message[]): unknown[] =>
  messages.filter((message) => message._tag === 'BlockMutationRejected').map((message) => message['reason'])
const corruptCell = (frame: string): string => {
  const parsed = JSON.parse(frame) as { message: { at: { x: unknown } } }
  parsed.message.at.x = 1.5
  return JSON.stringify(parsed)
}

type BlockCase = {
  readonly tag: 'BlockPlace' | 'BlockBreak'
  readonly frame: (player: string) => string
  /** Puts the cell in the state the mutation needs. */
  readonly prepare: (stage: Stage) => Promise<void>
}

const declareBlock = ({ tag, frame, prepare }: BlockCase): void => {
  const unchanged = async (stage: Stage, act: () => Promise<void>): Promise<void> => {
    await prepare(stage)
    const before = await stage.bob.revision()
    await act()
    expect.soft(await stage.bob.revision(), `${tag}: the world did not change`).toBe(before)
  }
  declare(tag, {
    normal: async (stage) => {
      await prepare(stage)
      stage.alice.send(frame('alice'))
      expect.soft(rejections(await stage.alice.barrier())).toEqual([])
      expect.soft((await stage.bob.barrier()).map((message) => message._tag)).toContain(tag)
    },
    invalid: (stage) => unchanged(stage, async () => {
      stage.alice.send(corruptCell(frame('alice')))
      await stage.alice.until(() => false)
      expect.soft(stage.alice.closeCode).toBe(1008)
    }),
    duplicate: async (stage) => {
      await prepare(stage)
      stage.alice.send(frame('alice'))
      stage.alice.send(frame('alice'))
      expect.soft(rejections(await stage.alice.barrier()), 'the second copy is refused').toHaveLength(1)
    },
    // The mutation arrives before the one that makes it possible.
    reordered: async (stage) => {
      await prepare(stage)
      const inverse = tag === 'BlockPlace' ? breakBlock('alice') : place('alice')
      stage.alice.send(inverse)
      stage.alice.send(frame('alice'))
      expect.soft(rejections(await stage.alice.barrier()), 'the premature one is refused').toHaveLength(1)
    },
    // Another player changes the same cell first.
    delayed: async (stage) => {
      await prepare(stage)
      stage.bob.send(frame('bob'))
      expect.soft(rejections(await stage.bob.barrier())).toEqual([])
      stage.alice.send(frame('alice'))
      expect.soft(rejections(await stage.alice.barrier()), 'the late one is refused').toHaveLength(1)
    },
    spoofed: (stage) => unchanged(stage, async () => {
      stage.bob.send(frame('alice'))
      expect.soft(rejections(await stage.bob.barrier())).toEqual(['unauthorized-player'])
    }),
  })
}

declareBlock({ tag: 'BlockPlace', frame: (player) => place(player), prepare: async () => {} })
declareBlock({
  tag: 'BlockBreak',
  frame: (player) => breakBlock(player),
  prepare: async ({ bob, alice }) => {
    bob.send(place('bob'))
    expect(rejections(await bob.barrier()), 'the block to break exists').toEqual([])
    await alice.barrier()
  },
})

const ping = (nonce: unknown): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'Ping', nonce: 0 })), message: { _tag: 'Ping', nonce } })
const nonces = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'Pong').map((message) => message['nonce'])
const pings = (sent: readonly number[]) => async (stage: Stage): Promise<void> => {
  for (const nonce of sent) stage.alice.send(ping(nonce))
  expect.soft(nonces(await stage.alice.barrier())).toEqual(sent)
}

declare('Ping', {
  normal: pings([-1]),
  invalid: async ({ alice }) => {
    alice.send(ping(1.5))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
  },
  duplicate: pings([-1, -1]),
  reordered: pings([-1, -2]),
  delayed: async (stage) => {
    await advanceWorld(stage)
    await pings([-1])(stage)
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(ping(-7))
    await bob.barrier()
    expect.soft(nonces(await alice.barrier()), 'a Pong goes to the asker only').toEqual([])
  },
})

const resync = (extra: object = {}): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'AuthoritativeResyncRequest', world: WORLD })), message: { _tag: 'AuthoritativeResyncRequest', world: WORLD, ...extra } })
const snapshots = (messages: readonly Message[]): Message[] => messages.filter((message) => message._tag === 'AuthoritativeSnapshot')
const resyncs = (frames: readonly object[], expected: number) => async ({ alice }: Stage): Promise<void> => {
  for (const extra of frames) alice.send(resync(extra))
  expect.soft(snapshots(await alice.barrier())).toHaveLength(expected)
}

declare('AuthoritativeResyncRequest', {
  normal: resyncs([{}], 1),
  invalid: async ({ alice }) => {
    alice.send(resync({ lastKnownRevision: -1 }))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
  },
  duplicate: resyncs([{}, {}], 2),
  reordered: resyncs([{ lastKnownRevision: 9 }, { lastKnownRevision: 0 }], 2),
  delayed: async (stage) => {
    const before = await stage.alice.revision()
    await advanceWorld(stage)
    await stage.alice.barrier()
    stage.alice.send(resync({ lastKnownRevision: before }))
    const [snapshot] = snapshots(await stage.alice.barrier())
    expect.soft(Number(snapshot?.['revision']), 'a stale client receives the current revision').toBeGreaterThan(before)
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(resync())
    await bob.barrier()
    expect.soft(snapshots(await alice.barrier()), 'a snapshot goes to the asker only').toEqual([])
  },
})

const leave = (player: string): string => wire({ _tag: 'PlayerLeave', player })
const leaves = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'PlayerLeave').map((message) => message['player'])

declare('PlayerLeave', {
  normal: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1000)
    expect.soft(leaves(await bob.barrier())).toEqual(['alice'])
  },
  invalid: async ({ alice, bob }) => {
    alice.send(leave('alice').replace('"alice"', '5'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(leaves(await bob.barrier())).toEqual(['alice'])
  },
  duplicate: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    alice.send(leave('alice'))
    await alice.until(() => false)
    expect.soft(leaves(await bob.barrier()), 'one departure').toEqual(['alice'])
  },
  reordered: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    alice.send(chat('alice', 'after leaving'))
    await alice.until(() => false)
    expect.soft(texts(await bob.barrier()), 'nothing is relayed after leaving').toEqual([])
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(leave('alice'))
    await stage.alice.until(() => false)
    expect.soft(leaves(await stage.bob.barrier())).toEqual(['alice'])
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(leave('alice'))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    await alice.barrier()
    expect.soft(alice.closeCode, 'alice stays connected').toBeUndefined()
  },
})

/** A connection that has authenticated as `player` but not joined. */
const authenticated = async (url: string, player: string): Promise<Client> => {
  const client = await Client.open(url)
  client.send(resume(player))
  await client.until((message) => message._tag === 'PlayerResumeAccepted')
  return client
}
const withClient = async (opening: Promise<Client>, run: (client: Client) => Promise<void>): Promise<void> => {
  const client = await opening
  try {
    await run(client)
  } finally {
    client.close()
  }
}
const refused = async (client: Client, label: string): Promise<void> => {
  await client.until(() => false)
  expect.soft(client.closeCode, label).toBe(1008)
}
const joinedPlayers = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'PlayerJoin').map((message) => message['player'])

declare('PlayerResume', {
  normal: ({ url }) => withClient(authenticated(url, 'carol'), async (carol) => {
    expect.soft(carol.closeCode).toBeUndefined()
  }),
  invalid: ({ url }) => withClient(Client.open(url), async (carol) => {
    carol.send(JSON.stringify({ _tag: 'PlayerResume', player: 5 }))
    await refused(carol, 'a malformed resume is refused')
  }),
  duplicate: ({ url }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(resume('carol'))
    await refused(carol, 'a second resume is not a join')
  }),
  reordered: ({ url }) => withClient(Client.open(url), async (carol) => {
    carol.send(join_('carol'))
    carol.send(resume('carol'))
    await refused(carol, 'join before resume is refused')
  }),
  delayed: (stage) => withClient(Client.open(stage.url), async (carol) => {
    await advanceWorld(stage)
    carol.send(resume('carol'))
    await carol.until((message) => message._tag === 'PlayerResumeAccepted')
    expect.soft(carol.closeCode).toBeUndefined()
  }),
  spoofed: ({ url, alice }) => withClient(Client.open(url), async (intruder) => {
    intruder.send(resume('alice'))
    await refused(intruder, 'a connected id cannot be claimed')
    await alice.barrier()
    expect.soft(alice.closeCode, 'alice stays connected').toBeUndefined()
  }),
})

declare('PlayerJoin', {
  normal: ({ url, bob }) => withClient(Client.joined(url, 'carol'), async () => {
    expect.soft(joinedPlayers(await bob.barrier())).toEqual(['carol'])
  }),
  invalid: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(join_('carol').replace('"x":0', '"x":"far"'))
    await refused(carol, 'a malformed join is refused')
    expect.soft(joinedPlayers(await bob.barrier())).toEqual([])
  }),
  duplicate: ({ url, bob }) => withClient(Client.joined(url, 'carol'), async (carol) => {
    carol.send(join_('carol'))
    await refused(carol, 'a second join is refused')
    expect.soft(joinedPlayers(await bob.barrier()), 'announced once').toEqual(['carol'])
  }),
  reordered: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(chat('carol', 'early'))
    carol.send(join_('carol'))
    await refused(carol, 'a message before the join is refused')
    expect.soft(texts(await bob.barrier())).toEqual([])
  }),
  delayed: (stage) => withClient(authenticated(stage.url, 'carol'), async (carol) => {
    await advanceWorld(stage)
    carol.send(join_('carol'))
    expect.soft((await carol.barrier()).map((message) => message._tag)).toContain('AuthoritativeSnapshot')
  }),
  spoofed: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(join_('dave'))
    await refused(carol, 'joining as someone else is refused')
    expect.soft(joinedPlayers(await bob.barrier())).toEqual([])
  }),
})
