import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { enchantingTableOffers } from '../apps/web/enchanting-offers'
import { Client } from '../e2e/catalog/exec/s12-wire'

const start = (stateFile: string): Promise<{ child: ChildProcess; url: string }> => new Promise((resolve, reject) => {
  const child = spawn(join(process.cwd(), 'node_modules/.bin/mc-server'), [
    '--host', '127.0.0.1', '--port', '0', '--world', 'overworld', '--seed', '0', '--state-file', stateFile,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('server startup timed out')) }, 20_000)
  child.once('error', (error) => { clearTimeout(timer); reject(error) })
  child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${String(code)}`)) })
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString()
    const url = /listening on (ws:\/\/\S+)/.exec(output)?.[1]
    if (url !== undefined) { clearTimeout(timer); resolve({ child, url }) }
  })
  child.stderr.resume()
})

describe('enchanting with mc-server 0.7.0', () => {
  it('accepts the displayed book offer and publishes the enchanted book', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mc-enchanting-'))
    try {
      const stateFile = join(directory, 'state.json')
      const at = { x: 2, y: 200, z: 0 }
      await writeFile(stateFile, JSON.stringify({ format: 3, worldId: 'overworld', seed: 0, state: {
        revision: 0, blocks: [{ at, block: 'enchanting_table' }],
        playerPositions: [{ player: 'alice', at: { x: 0.5, y: 200, z: 0.5 }, facing: { yawRadians: 0, pitchRadians: 0 } }],
        inventories: [{ player: 'alice', state: { selectedSlot: 0, slots: Array.from({ length: 36 }, (_, slot) =>
          slot === 0 ? { item: 'book', count: 1, components: null } : slot === 1 ? { item: 'lapis_lazuli', count: 3, components: null } : null) } }],
        vitals: [{ player: 'alice', state: { health: 20, hunger: 20, experience: 10_000 } }],
      } }))
      await writeFile(`${stateFile}.auth.json`, JSON.stringify({ format: 2, players: { alice: { current: '0'.repeat(64) } } }))
      const server = await start(stateFile)
      let client: Client | undefined
      try {
        client = await Client.joined(server.url, 'alice')
        const expected = Result.getOrThrow(enchantingTableOffers({ seed: 0, item: { item: 'book', durability: null, enchantments: [] }, bookshelfCount: 0 }))[0]
        expect(expected).toBeDefined()
        client.send(JSON.stringify({ _tag: 'EnchantingCommand', commandId: 'book', player: 'alice', world: 'overworld',
          expectedRevision: await client.revision(), slot: 0, offer: 0, at, bookshelfCount: 0 }))
        const messages = await client.barrier()
        expect(messages).toContainEqual(expect.objectContaining({ _tag: 'EnchantingCommandResult', commandId: 'book', accepted: true }))
        expect(messages).toContainEqual(expect.objectContaining({ _tag: 'PlayerEnchantmentsDelta', items: [expect.objectContaining({
          slot: 0, item: expect.objectContaining({ item: 'enchanted_book', enchantments: expected!.enchantments }),
        })] }))
        expect(messages).toContainEqual(expect.objectContaining({ _tag: 'PlayerInventoryDelta', state: expect.objectContaining({
          slots: expect.arrayContaining([expect.objectContaining({ item: 'enchanted_book', count: 1 })]),
        }) }))
      } finally {
        client?.close()
        if (server.child.exitCode === null) await new Promise<void>((resolve) => {
          const timer = setTimeout(() => server.child.kill('SIGKILL'), 5_000)
          server.child.once('exit', () => { clearTimeout(timer); resolve() })
          server.child.kill('SIGTERM')
        })
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)
})
