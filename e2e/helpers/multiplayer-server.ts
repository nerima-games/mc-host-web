import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import type { NetworkMessage } from '@nerima-games/mx-multiplayer'
import { tsImport } from 'tsx/esm/api'
import { WebSocket } from 'ws'

export type MultiplayerServer = { readonly process: ChildProcess; readonly url: string }

export type MultiplayerClaims = { readonly format: 1; readonly players: Record<string, string> }

/** The claims file that lets `players` register the positions already saved in a state file. */
export const claimsFor = (players: Record<string, string>): MultiplayerClaims => ({
  format: 1,
  players: Object.fromEntries(Object.entries(players).map(([player, secret]) => [
    player,
    createHash('sha256').update(secret).digest('hex'),
  ])),
})

export const startServer = (
  stateFile: string,
  claimsFile: string,
  worldId = 'overworld',
  seed = 0,
): Promise<MultiplayerServer> =>
  new Promise((resolve, reject) => {
    const child = spawn(join(process.cwd(), 'node_modules/.bin/mc-server'), [
      '--host', '127.0.0.1',
      '--port', '0',
      '--world', worldId,
      '--seed', String(seed),
      '--state-file', stateFile,
      '--legacy-player-claims-file', claimsFile,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    const timeout = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error(`multiplayer server start timed out: ${stderr}`))
    }, 10_000)
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timeout)
      reject(new Error(`multiplayer server exited with ${String(code)}: ${stderr}`))
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      const match = /multiplayer server listening on (ws:\/\/[^\s]+)/.exec(chunk.toString())
      if (match?.[1] === undefined) return
      clearTimeout(timeout)
      resolve({ process: child, url: match[1] })
    })
  })

// `child.kill()` only sends the signal; it does not wait for the process to
// actually exit. A `finally` block that killed the server and immediately
// `rm(stateDirectory, { recursive: true })`'d its directory raced the child's
// own shutdown writes to that directory, observed as
// `ENOTEMPTY: directory not empty, rmdir '...'` and — worse — as orphaned
// multiplayer-server processes still running (and still holding a port) long
// after the run that spawned them finished, degrading later tests in the
// same suite run. Wait for the real `exit` event before deleting anything,
// escalating to SIGKILL if the process ignores SIGTERM.
export const stopServer = (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 5_000)
    child.once('exit', () => {
      clearTimeout(forceKill)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

const received = (socket: WebSocket, tag: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const onMessage = (data: Buffer): void => {
      const frame = JSON.parse(data.toString()) as { readonly _tag?: string; readonly message?: { readonly _tag?: string } }
      if ((frame.message ?? frame)._tag !== tag) return
      socket.off('message', onMessage)
      resolve()
    }
    socket.on('message', onMessage)
    socket.once('error', reject)
    socket.once('close', () => reject(new Error(`the socket closed before ${tag}`)))
  })

/** A player with no game client, for a case that only needs someone else to be connected. */
export const joinOverSocket = async (serverUrl: string, player: string, name: string): Promise<WebSocket> => {
  const { encodeFrame } = await tsImport('@nerima-games/mx-multiplayer', import.meta.url) as typeof import('@nerima-games/mx-multiplayer')
  const frame = encodeFrame({ _tag: 'PlayerJoin', player, name, at: { x: 0, y: 64, z: 0 } } as NetworkMessage)
  if (frame._tag === 'Failure') throw frame.failure
  const socket = new WebSocket(serverUrl)
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  const resumed = received(socket, 'PlayerResumeAccepted')
  socket.send(JSON.stringify({ _tag: 'PlayerResume', player }))
  await resumed
  const joined = received(socket, 'WorldSnapshot')
  socket.send(frame.success)
  await joined
  return socket
}
