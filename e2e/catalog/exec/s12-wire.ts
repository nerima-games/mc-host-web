// The multiplayer wire protocol spoken over `ws` against a real mc-server, without a browser.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from '@playwright/test'
import { tsImport } from 'tsx/esm/api'
import { WebSocket } from 'ws'

type Protocol = typeof import('@nerima-games/mx-multiplayer')
const { decodeFrame: decode, encodeFrame } = await tsImport('@nerima-games/mx-multiplayer', import.meta.url) as Protocol
export const decodeFrame: Protocol['decodeFrame'] = decode

export const WORLD = 'overworld'
export type World = 'overworld' | 'end'
const REPLY_TIMEOUT_MS = 5_000

export type Message = { readonly _tag: string; readonly [key: string]: unknown }
export type Point = { readonly x: number; readonly y: number; readonly z: number }

export const positionOf = (snapshot: Message, player: string): Point | undefined =>
  (snapshot['players'] as ReadonlyArray<{ player: string; at: Point }> | undefined)?.find((entry) => entry.player === player)?.at
/** A snapshot without the clock and the age of dropped items, which the server's tick moves on its own. */
export const stable = ({ timeWeather: _, ...rest }: Message): unknown =>
  JSON.parse(JSON.stringify(rest, (key, value: unknown) => key === 'ageTicks' ? undefined : value))

export const wire = (message: Record<string, unknown>): string => {
  const encoded = encodeFrame(message as unknown as Parameters<typeof encodeFrame>[0])
  if (encoded._tag === 'Failure') throw encoded.failure
  return encoded.success
}

export const resume = (player: string): string => JSON.stringify({ _tag: 'PlayerResume', player })
export const join_ = (player: string): string => wire({ _tag: 'PlayerJoin', player, name: player, at: { x: 0, y: 64, z: 0 } })

let pingNonce = 0

export class Client {
  private readonly inbox: Message[] = []
  private readonly socket: WebSocket
  private readonly world: World
  private waiter: (() => void) | undefined
  private latestDragon: Message | undefined
  closeCode: number | undefined
  /** Where the server put this player at join. */
  spawn: Point = { x: 0, y: 0, z: 0 }

  private constructor(socket: WebSocket, world: World) {
    this.socket = socket
    this.world = world
    socket.on('message', (data: Buffer) => {
      const frame = JSON.parse(data.toString()) as Message & { readonly message?: Message }
      const message = frame.message ?? frame
      if (message._tag === 'EnderDragonSnapshot') this.latestDragon = message
      this.inbox.push(message)
      this.waiter?.()
    })
    socket.on('close', (code) => {
      this.closeCode = code
      this.waiter?.()
    })
    socket.on('error', () => this.waiter?.())
  }

  static async open(url: string, world: World = WORLD): Promise<Client> {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    return new Client(socket, world)
  }

  static async joined(url: string, player: string, world: World = WORLD): Promise<Client> {
    const client = await Client.open(url, world)
    client.send(resume(player))
    await client.until((message) => message._tag === 'PlayerResumeAccepted')
    client.send(join_(player))
    const received = await client.barrier()
    expect(received.map((message) => message._tag), `${player} joins`).toContain('AuthoritativeSnapshot')
    const snapshot = received.find((message) => message._tag === 'WorldSnapshot')
    const at = snapshot === undefined ? undefined : positionOf(snapshot, player)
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
    this.send(wire({ _tag: 'AuthoritativeResyncRequest', world: this.world }))
    const snapshot = (await this.barrier()).find((message) => message._tag === 'AuthoritativeSnapshot')
    if (snapshot === undefined) throw new Error('resync returned no AuthoritativeSnapshot')
    return snapshot
  }

  async revision(): Promise<number> {
    return Number((await this.authoritative())['revision'])
  }

  async dragon(): Promise<Message> {
    await this.barrier()
    if (this.latestDragon === undefined) throw new Error('the server reported no dragon snapshot')
    return this.latestDragon
  }

  close(): void {
    this.socket.terminate()
  }
}

export type Stage = {
  readonly url: string
  /** The sender whose messages are under test. */
  readonly alice: Client
  /** Brings one more player in, who stays until the stage ends. */
  readonly join: (player: string) => Promise<Client>
  /** A second player in the same world, observing. */
  readonly bob: Client
}

const startServer = (stateFile: string, world: World): Promise<{ child: ChildProcess; url: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(join(process.cwd(), 'node_modules/.bin/mc-server'), [
      '--host', '127.0.0.1', '--port', '0', '--world', world, '--seed', '0', '--state-file', stateFile,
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

/** The part of a saved server world a test sets; the server fills in the rest. */
export type ServerState = Readonly<Record<string, unknown>>

/** Writes the save the server starts from. */
const writeState = (stateFile: string, state: ServerState, world: World): Promise<void> =>
  writeFile(stateFile, JSON.stringify({ format: 3, worldId: world, seed: 0, state: { revision: 0, blocks: [], ...state } }))

/** Makes the players known to the server before it starts. */
const register = (stateFile: string, players: readonly string[]): Promise<void> =>
  writeFile(`${stateFile}.auth.json`, JSON.stringify({
    format: 2,
    players: Object.fromEntries(players.map((player) => [player, { current: '0'.repeat(64) }])),
  }))

/**
 * Runs `run` against a fresh server, started from `state` when given, so that nothing sees the state another left.
 * The server lets 30 unknown names in per minute, and a player with saved state only when registered.
 */
export const withServer = async (
  run: (server: { readonly url: string }) => Promise<void>,
  state?: ServerState,
  registered: readonly string[] = state === undefined ? [] : ['alice', 'bob'],
  world: World = WORLD,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'mc-s12-'))
  const stateFile = join(directory, 'state.json')
  if (state !== undefined) await writeState(stateFile, state, world)
  if (registered.length > 0) await register(stateFile, registered)
  const server = await startServer(stateFile, world)
  try {
    await run({ url: server.url })
    const probe = await Client.joined(server.url, 'probe', world)
    probe.close()
    expect(server.child.exitCode, 'the server is still running').toBeNull()
  } finally {
    await stopServer(server.child)
    await rm(directory, { recursive: true, force: true })
  }
}

/** Two players on a server of their own. */
export const onStage = (
  run: (stage: Stage) => Promise<void>,
  state?: ServerState,
  registered?: readonly string[],
  world: World = WORLD,
): Promise<void> => withServer(async ({ url }) => {
  const clients: Client[] = []
  try {
    const join = async (player: string): Promise<Client> => {
      const client = await Client.joined(url, player, world)
      clients.push(client)
      return client
    }
    const alice = await join('alice')
    const bob = await join('bob')
    await alice.barrier()
    await run({ url, alice, bob, join })
  } finally {
    for (const client of clients) client.close()
  }
}, state, registered, world)
