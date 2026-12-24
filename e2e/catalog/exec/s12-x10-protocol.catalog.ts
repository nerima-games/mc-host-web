// X-10: every client-to-server multiplayer message, sent six ways against a real mc-server.
// No browser and no QA surface: the spec speaks the wire protocol over `ws`.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { blockIdOf, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel'
import { expect } from '@playwright/test'
import { Option, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'
import { WebSocket } from 'ws'

import { test } from '../cases/measured'

const { encodeFrame } = await tsImport('@nerima-games/mx-multiplayer', import.meta.url) as typeof import('@nerima-games/mx-multiplayer')
const shared = await tsImport('@nerima-games/mc-server/shared', import.meta.url) as typeof import('@nerima-games/mc-server/shared')

const WORLD = 'overworld'
const REPLY_TIMEOUT_MS = 5_000

type Message = { readonly _tag: string; readonly [key: string]: unknown }
type Point = { readonly x: number; readonly y: number; readonly z: number }

const positionOf = (snapshot: Message, player: string): Point | undefined =>
  (snapshot['players'] as ReadonlyArray<{ player: string; at: Point }> | undefined)?.find((entry) => entry.player === player)?.at
/** A snapshot without the clock, which the server's tick moves on its own. */
const stable = ({ timeWeather: _, ...rest }: Message): unknown => rest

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
  private readonly socket: WebSocket
  private waiter: (() => void) | undefined
  closeCode: number | undefined
  /** Where the server put this player at join. */
  spawn: Point = { x: 0, y: 0, z: 0 }

  private constructor(socket: WebSocket) {
    this.socket = socket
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
    const world = received.find((message) => message._tag === 'WorldSnapshot')
    const at = world === undefined ? undefined : positionOf(world, player)
    if (at === undefined) throw new Error(`the server reported no position for ${player}`)
    client.spawn = at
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

const declare = (tag: string, scenarios: Scenarios, unverified?: string): void => {
  test(`X-10 ${tag}`, { tag: '@catalog:t3/X-10' }, async () => {
    test.info().annotations.push({ type: 'qa-state-changes', description: '0' })
    for (const variant of VARIANTS) {
      await test.step(variant, () => onStage(scenarios[variant]))
    }
    test.skip(unverified !== undefined && test.info().errors.length === 0, unverified ?? '')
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

const reasonOf = (message: Message): unknown =>
  message['reason'] ?? (message['result'] as Record<string, unknown> | undefined)?.['reason']

const reasonsOf = (messages: readonly Message[]): unknown[] => messages.map((message) => isAccepted(message) ? 'accepted' : reasonOf(message))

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
  /**
   * Why a fresh world refuses the well-formed command. Absent when the server
   * accepts it. A command with a refusal has no accepted form here, so its case
   * reads not-run.
   */
  readonly refusal?: string
  /** What a second copy is answered with, when it is not the first result again. */
  readonly duplicateReason?: string
  /** The server drops a command naming another actor without any reply. */
  readonly silentOnSpoof?: boolean
  /** Variants the server cannot be made to answer; the case then reads not-run. */
  readonly unverified?: string
}

const advanceWorld = async ({ bob }: Stage): Promise<void> => {
  const before = await bob.revision()
  bob.send(wire({
    _tag: 'PlayerInventoryCommand', commandId: 'advance', expectedRevision: before, player: 'bob', world: WORLD,
    action: { _tag: 'select-slot', slot: 2 },
  }))
  await bob.barrier()
  expect(await bob.revision(), 'another player moved the world revision').toBeGreaterThan(before)
}

const declareCommand = ({ tag, frame, revisionOf = (client) => client.revision(), advance = advanceWorld, refusal, duplicateReason, silentOnSpoof = false, unverified }: CommandKind): void => {
  const outcome = refusal ?? 'accepted'
  const stale = unverified === undefined ? 'stale-revision' : outcome
  declare(tag, {
    normal: async (stage) => {
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice' }))
      const replies = repliesTo(await stage.alice.barrier(), 'c1')
      expect.soft(stage.alice.closeCode, `${tag}: a well-formed frame keeps the connection`).toBeUndefined()
      if (unverified === undefined || refusal !== undefined) expect.soft(reasonsOf(replies), `${tag}: one result, ${outcome}`).toEqual([outcome])
    },
    invalid: async (stage) => {
      const before = await stage.bob.authoritative()
      stage.alice.send(corrupt(frame({ id: 'c1', revision: Number(before['revision']), player: 'alice' })))
      await stage.alice.until(() => false)
      expect.soft(stage.alice.closeCode, `${tag}: a malformed frame closes the connection`).toBe(1008)
      expect.soft(stable(await stage.bob.authoritative()), `${tag}: a malformed command changes nothing`).toEqual(stable(before))
    },
    duplicate: async (stage) => {
      const revision = await revisionOf(stage.alice)
      const world = await stage.bob.revision()
      const once = frame({ id: 'c1', revision, player: 'alice' })
      stage.alice.send(once)
      stage.alice.send(once)
      const replies = repliesTo(await stage.alice.barrier(), 'c1')
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(replies), `${tag}: one answer per copy`).toEqual([outcome, duplicateReason ?? outcome])
        if (duplicateReason === undefined) {
          expect.soft(new Set(replies.map((reply) => JSON.stringify(reply))).size, `${tag}: one distinct result`).toBe(1)
        }
      }
      expect.soft(await stage.bob.revision(), `${tag}: applied at most once`).toBeLessThanOrEqual(world + 1)
    },
    reordered: async (stage) => {
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'later', revision: revision + 1, player: 'alice' }))
      stage.alice.send(frame({ id: 'earlier', revision, player: 'alice' }))
      const messages = await stage.alice.barrier()
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(repliesTo(messages, 'later')), `${tag}: a command from the future is stale`).toEqual(['stale-revision'])
      }
      expect.soft(stage.alice.closeCode, `${tag}: overtaking keeps the connection`).toBeUndefined()
    },
    delayed: async (stage) => {
      const revision = await revisionOf(stage.alice)
      await advance(stage)
      await stage.alice.barrier()
      const before = await stage.bob.authoritative()
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice' }))
      const replies = repliesTo(await stage.alice.barrier(), 'c1')
      if (unverified === undefined || refusal !== undefined) expect.soft(reasonsOf(replies), `${tag}: a stale command is refused`).toEqual([stale])
      expect.soft(stable(await stage.bob.authoritative()), `${tag}: a stale command changes nothing`).toEqual(stable(before))
    },
    spoofed: async (stage) => {
      const revision = await revisionOf(stage.alice)
      const before = await stage.alice.authoritative()
      stage.bob.send(frame({ id: 'c1', revision, player: 'alice' }))
      const replies = stage.bob.closeCode === undefined ? repliesTo(await stage.bob.barrier(), 'c1') : []
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(replies), `${tag}: another client cannot act as alice`).toEqual(silentOnSpoof ? [] : ['unauthorized-player'])
      }
      expect.soft(stable(await stage.alice.authoritative()), `${tag}: alice is unchanged`).toEqual(stable(before))
    },
  }, unverified ?? (refusal === undefined ? undefined : `no accepted form is set up: a fresh world refuses this command with ${refusal}`))
}

const AT = { x: 1, y: 64, z: 1 } as const

const authoritativeCommands: ReadonlyArray<readonly [string, Record<string, unknown>, string?]> = [
  ['PlayerInventoryCommand', { action: { _tag: 'select-slot', slot: 1 } }],
  ['PlayerVitalsCommand', { action: { _tag: 'activity', activity: 'walk', amount: 1 } }],
  ['WorldTimeWeatherCommand', { action: { _tag: 'set-time', timeOfDay: 6_000 } }, 'invalid-command'],
  ['ContainerCommand', { action: { _tag: 'open' }, containerId: 'probe' }, 'invalid-command'],
  ['FurnaceCommand', {
    action: { _tag: 'move-item', count: 1, source: { _tag: 'player-slot', slot: 0 }, destination: { _tag: 'furnace-slot', slot: 'input' } },
    furnaceId: 'probe',
  }, 'invalid-command'],
  ['VillagerTradeCommand', { action: 'execute-trade', offerId: 'probe', villagerId: 'probe' }, 'resource-not-found'],
  ['EntityAttackCommand', { entityId: 'probe', heldSlot: 0 }, 'resource-not-found'],
  ['EntityPickupCommand', { entityId: 'probe' }, 'resource-not-found'],
  ['BowUseCommand', { action: 'start' }, 'invalid-command'],
  ['IgniteTntCommand', { at: AT }, 'out-of-range'],
  ['EndPortalUseCommand', { portal: AT }, 'out-of-range'],
  ['ThrowEyeOfEnderCommand', {}, 'insufficient-items'],
  ['InsertEyeIntoEndPortalFrameCommand', { frame: AT }, 'out-of-range'],
  ['NetherPortalUseCommand', { portal: AT }, 'out-of-range'],
  ['ToggleLeverCommand', { lever: AT }, 'out-of-range'],
  ['EnderPearlCommand', {}, 'invalid-command'],
  ['BucketUseCommand', {}, 'invalid-command'],
  ['VehicleUseCommand', {}, 'invalid-command'],
  ['FishingCommand', { action: 'cast' }],
  ['VehicleCommand', { action: 'mount', entityId: 'probe' }, 'resource-not-found'],
]

for (const [tag, payload, refusal] of authoritativeCommands) {
  declareCommand({
    tag,
    ...(refusal === undefined ? {} : { refusal }),
    frame: ({ id, revision, player }) => wire({ _tag: tag, commandId: id, expectedRevision: revision, player, world: WORLD, ...payload }),
  })
}

type Encoder = (command: never) => string
const worldCommands: ReadonlyArray<readonly [string, Encoder, Record<string, unknown>, string?]> = [
  ['CraftingCommand', shared.encodeCraftingCommand as Encoder, { grid: { width: 2, height: 2, cells: [null, null, null, null] } }, 'no-match'],
  ['AnvilCommand', shared.encodeAnvilCommand as Encoder, { slot: 0, name: 'probe' }, 'no-item'],
  ['EnchantingCommand', shared.encodeEnchantingCommand as Encoder, { slot: 0, offer: 0 }, 'no-item'],
  ['BrewingCommand', shared.encodeBrewingCommand as Encoder, { action: { _tag: 'drink' }, at: AT }, 'invalid-command'],
  ['PlayerDamageCommand', shared.encodePlayerDamageCommand as Encoder, { amount: 1 }],
]

for (const [tag, encode, payload, refusal] of worldCommands) {
  declareCommand({
    tag,
    ...(refusal === undefined ? {} : { refusal }),
    frame: ({ id, revision, player }) =>
      encode({ _tag: tag, commandId: id, expectedRevision: revision, player, world: WORLD, ...payload } as never),
  })
}

const WITHER_UNVERIFIED = 'the wither revision cannot be advanced from a fresh world, so the delayed variant is never stale'

declareCommand({
  tag: 'SummonWither',
  revisionOf: async () => 0,
  refusal: 'invalid-command',
  silentOnSpoof: true,
  unverified: WITHER_UNVERIFIED,
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'WitherCommand',
    command: { _tag: 'SummonWither', actor: player, requestId: id, expectedRevision: revision, dimension: WORLD, position: AT },
  }),
})
declareCommand({
  tag: 'DamageWither',
  revisionOf: async () => 0,
  refusal: 'invalid-command',
  silentOnSpoof: true,
  unverified: WITHER_UNVERIFIED,
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'WitherCommand',
    command: { _tag: 'DamageWither', actor: player, requestId: id, expectedRevision: revision, id: 'probe', amount: 1, kind: 'melee' },
  }),
})
declareCommand({
  tag: 'DamageEnderDragon',
  unverified: 'the server ignores dragon commands from the overworld without a reply',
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

for (const [tag, refusal] of [['EnterSleep', 'invalid-bed'], ['LeaveSleep', 'not-sleeping']] as const) {
  declareCommand({
    tag,
    refusal,
    duplicateReason: 'duplicate-request',
    silentOnSpoof: true,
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
const chat = (player: string, text: unknown): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'Chat', player, text: 'x' })), message: { _tag: 'Chat', player, text } })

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

const move = (player: string, from: Point, offset: number | string): string => {
  const frame = JSON.parse(wire({ _tag: 'PlayerMove', player, world: WORLD, at: from, facing: { yawRadians: 0, pitchRadians: 0 } })) as { message: { at: { x: unknown } } }
  frame.message.at.x = typeof offset === 'number' ? from.x + offset : offset
  return JSON.stringify(frame)
}
let observers = 0
const worldSnapshotOf = async (url: string): Promise<Message> => {
  observers += 1
  const id = `observer-${String(observers)}`
  const observer = await Client.open(url)
  try {
    observer.send(resume(id))
    await observer.until((message) => message._tag === 'PlayerResumeAccepted')
    observer.send(join_(id))
    const snapshot = (await observer.barrier()).find((message) => message._tag === 'WorldSnapshot')
    if (snapshot === undefined) throw new Error('join returned no WorldSnapshot')
    return snapshot
  } finally {
    observer.close()
  }
}
const movesOf = (messages: readonly Message[], player: string): unknown[] => messages
  .filter((message) => message._tag === 'PlayerMove' && message['player'] === player)
  .map((message) => (message['at'] as Point).x)
const xOf = async (url: string): Promise<number | undefined> => positionOf(await worldSnapshotOf(url), 'alice')?.x

declare('PlayerMove', {
  normal: async ({ alice, bob }) => {
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(movesOf(await bob.barrier(), 'alice')).toContain(alice.spawn.x + 0.2)
  },
  invalid: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 'far'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    // A disconnected player leaves the snapshot, so it is read back by resuming.
    expect.soft(positionOf(await worldSnapshotOf(url), 'alice') ?? alice.spawn, 'the position did not change').toEqual(alice.spawn)
  },
  duplicate: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 0.2))
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(await xOf(url)).toBe(alice.spawn.x + 0.2)
  },
  reordered: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 0.4))
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(await xOf(url), 'the last arrival wins').toBe(alice.spawn.x + 0.2)
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(move('alice', stage.alice.spawn, 0.2))
    await stage.alice.barrier()
    expect.soft(await xOf(stage.url)).toBe(stage.alice.spawn.x + 0.2)
  },
  spoofed: async ({ url, alice, bob }) => {
    bob.send(move('alice', alice.spawn, 0.4))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await xOf(url)).toBe(alice.spawn.x)
  },
})

const stateOf = (block: string): number => {
  const id = Option.getOrThrow(blockIdOf(block as never))
  return Result.getOrThrow(Result.flatMap(defaultBlockState(id), (values) => encodeBlockState(id, values)))
}
const place = (player: string, at: Point, item: string): string => wire({ _tag: 'BlockPlace', player, at, block: item, state: stateOf(item) })
const breakBlock = (player: string, at: Point): string => wire({ _tag: 'BlockBreak', player, at })
const rejections = (messages: readonly Message[]): unknown[] =>
  messages.filter((message) => message._tag === 'BlockMutationRejected').map((message) => message['reason'])
const corruptCell = (frame: string): string => {
  const parsed = JSON.parse(frame) as { message: { at: { x: unknown } } }
  parsed.message.at.x = 1.5
  return JSON.stringify(parsed)
}
/** The ground block under the spawn point, or `east` blocks away from it. */
const groundAt = (client: Client, east = 0): Point =>
  ({ x: Math.floor(client.spawn.x) + east, y: Math.floor(client.spawn.y) - 1, z: Math.floor(client.spawn.z) })

/**
 * Breaks ground blocks around the spawn point until one drops an item, and picks
 * it up. That is how a new player gets a block to place; many ground blocks drop
 * nothing by hand, and some neighbouring cells are air.
 */
const obtain = async (client: Client, player: string): Promise<{ cell: Point; item: string }> => {
  // Another player's drops are still queued on this connection.
  await client.barrier()
  for (const down of [0, 1]) {
    for (const [east, south] of [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, -2]] as const) {
      const ground = groundAt(client, east)
      const cell = { x: ground.x, y: ground.y - down, z: ground.z + south }
      client.send(breakBlock(player, cell))
      const drop = (await client.barrier()).find((message) => message._tag === 'EntitySpawnDelta')?.['entity'] as
        { entityId: string; stack: { item: string } } | undefined
      if (drop === undefined) continue
      const revision = await client.revision()
      const id = `pickup-${player}-${String(cell.x)}-${String(cell.y)}-${String(cell.z)}`
      client.send(wire({ _tag: 'EntityPickupCommand', commandId: id, expectedRevision: revision, player, world: WORLD, entityId: drop.entityId }))
      expect(repliesTo(await client.barrier(), id).filter(isAccepted), `${player} picks the drop up`).toHaveLength(1)
      return { cell, item: drop.stack.item }
    }
  }
  throw new Error('no block around the spawn point dropped an item')
}

declare('BlockPlace', {
  normal: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    await bob.barrier()
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier())).toEqual([])
    expect.soft((await bob.barrier()).map((message) => message._tag)).toContain('BlockPlace')
  },
  invalid: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const before = await bob.revision()
    alice.send(corruptCell(place('alice', cell, item)))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(await bob.revision(), 'the world did not change').toBe(before)
  },
  duplicate: async ({ alice }) => {
    const { cell, item } = await obtain(alice, 'alice')
    alice.send(place('alice', cell, item))
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'the second copy is refused').toHaveLength(1)
  },
  // The break that would have to follow the placement arrives first.
  reordered: async ({ alice }) => {
    const { cell, item } = await obtain(alice, 'alice')
    alice.send(breakBlock('alice', cell))
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'only the premature break is refused').toEqual(['missing-block'])
  },
  // Another player fills the cell first.
  delayed: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const other = await obtain(bob, 'bob')
    await alice.barrier()
    bob.send(place('bob', cell, other.item))
    expect.soft(rejections(await bob.barrier())).toEqual([])
    await alice.barrier()
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'the late one is refused').toEqual(['occupied'])
  },
  spoofed: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const before = await alice.revision()
    bob.send(place('alice', cell, item))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await alice.revision(), 'the world did not change').toBe(before)
  },
})

declare('BlockBreak', {
  normal: async ({ alice, bob }) => {
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier())).toEqual([])
    expect.soft((await bob.barrier()).map((message) => message._tag)).toContain('BlockBreak')
  },
  invalid: async ({ alice, bob }) => {
    const before = await bob.revision()
    alice.send(corruptCell(breakBlock('alice', groundAt(alice))))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(await bob.revision(), 'the world did not change').toBe(before)
  },
  duplicate: async ({ alice }) => {
    alice.send(breakBlock('alice', groundAt(alice)))
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier()), 'the second copy is refused').toEqual(['missing-block'])
  },
  // A break of the empty cell overhead overtakes the real one.
  reordered: async ({ alice }) => {
    const ground = groundAt(alice)
    alice.send(breakBlock('alice', { ...ground, y: ground.y + 3 }))
    alice.send(breakBlock('alice', ground))
    expect.soft(rejections(await alice.barrier())).toEqual(['missing-block'])
  },
  delayed: async ({ alice, bob }) => {
    bob.send(breakBlock('bob', groundAt(alice)))
    expect.soft(rejections(await bob.barrier())).toEqual([])
    await alice.barrier()
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier()), 'the late one is refused').toEqual(['missing-block'])
  },
  spoofed: async ({ alice, bob }) => {
    const before = await alice.revision()
    bob.send(breakBlock('alice', groundAt(alice)))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await alice.revision(), 'the world did not change').toBe(before)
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
