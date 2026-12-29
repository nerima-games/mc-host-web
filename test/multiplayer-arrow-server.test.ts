import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { claimsFor, startServer, stopServer } from '../e2e/helpers/multiplayer-server'

it('uses the pinned server to hit the upper part of a ghast body', async () => {
  const output = join(process.cwd(), 'test-results')
  await mkdir(output, { recursive: true })
  const directory = await mkdtemp(join(output, 'mp-arrow-'))
  const stateFile = join(directory, 'state.json')
  const claimsFile = join(directory, 'claims.json')
  await writeFile(stateFile, JSON.stringify({
    format: 1, worldId: 'overworld', seed: 0,
    state: {
      revision: 0, blocks: [], inventories: [], playerPositions: [], vitals: [],
      timeWeather: { timeOfDay: 6000, weather: 'clear' }, containers: [], furnaces: [], villagerTrades: [],
      entities: [
        { _tag: 'living', entityId: 'tall-target', entityType: 'ghast', at: { x: 0, y: 210, z: -4 }, health: 20, maxHealth: 20 },
        { _tag: 'arrow', entityId: 'high-arrow', at: { x: 1.5, y: 213, z: -7 }, velocity: { x: 0, y: 0, z: 30 }, damage: 2, owner: null, ageTicks: 0 },
      ],
    },
  }))
  await writeFile(claimsFile, JSON.stringify(claimsFor({})))
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    server = await startServer(stateFile, claimsFile)
    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(stateFile, 'utf8')) as { state: { entities: Array<{ entityId: string; health?: number }> } }
      expect(saved.state.entities.find((entity) => entity.entityId === 'tall-target')?.health).toBe(18)
    }, { timeout: 10_000 })
  } finally {
    if (server !== undefined) await stopServer(server.process)
    await rm(directory, { recursive: true })
  }
}, 20_000)
