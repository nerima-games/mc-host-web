import { emptySessionFields } from './fixtures/u9-session'
import { Effect, Option, Result, Schema } from 'effect'
import { CropSnapshotSchema, emptyBrewingState } from '@nerima-games/mc-sim'
import { emptyStatusEffectState, makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { describe, expect, it } from 'vitest'
import { createHostGameEvents, createPortalStates, portalKeyOf } from '../apps/web/entrypoints/host-game-events'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, type SessionHead } from '../apps/web/session-persistence'

describe('portal ledger', () => {
  it('keys a portal by dimension and position', () => {
    expect(portalKeyOf({ dimension: 'end', position: { x: -1, y: 64, z: 8 } })).toBe('["end",-1,64,8]')
  })

  it('starts empty when no session is loaded', () => {
    expect(createPortalStates(Option.none()).size).toBe(0)
  })

  it('restores saved portals by dimension and position', async () => {
    const portals = [
      { dimension: 'overworld', position: { x: 10, y: 64, z: -7 } },
      { dimension: 'nether', position: { x: 10, y: 64, z: -7 } },
    ] as const
    const generated = await Effect.runPromise(makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const head: SessionHead = {
      sessionId: 'saved', revision: 'r1', metadata: { name: 'Saved', mode: 'survival', difficulty: 'normal' }, chunks: [],
      state: {
        ...emptySessionFields,
        seed: 1, dimension: 'overworld', player: await Effect.runPromise(generated.player.pose),
        storage: await Effect.runPromise(generated.inventory.storageSnapshot),
        containerStorage: await Effect.runPromise(generated.inventory.containerStorageSnapshot),
        vitals: await Effect.runPromise(generated.vitals.snapshot),
        time: { ticks: 0, dayLengthTicks: 24_000 }, weather: { weather: 'clear', remainingSecs: 120 },
        redstone: { levers: [], outputs: [] }, furnaces: [], portals,
        crops: await Effect.runPromise(Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] })),
        entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE,
        brewing: Result.getOrThrow(emptyBrewingState()), statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
      },
    }

    expect([...createPortalStates(Option.some(head))]).toEqual([
      ['["overworld",10,64,-7]', portals[0]],
      ['["nether",10,64,-7]', portals[1]],
    ])
  })
})

describe('portal chunk loading', () => {
  it('loads the chunks a portal is built in through the chunk loader', async () => {
    const loaded: string[] = []
    const context = { dimension: 'overworld', streamLoaded: new Set<string>() }
    const events = createHostGameEvents({
      portalStates: new Map(),
      getOrCreateDimensionChunkContext: () => context,
      loadChunk: (_context: unknown, coord: { readonly cx: number; readonly cz: number }) =>
        Effect.sync(() => { loaded.push(`${String(coord.cx)},${String(coord.cz)}`) }),
      writeBlocksThroughPort: () => Effect.void,
      onChunkStreamedIn: () => {},
      markSessionDirty: () => {},
    } as unknown as Parameters<typeof createHostGameEvents>[0])

    await Effect.runPromise(events.materializePortal('overworld', {
      frame: [{ x: 15, y: 64, z: 0 }],
      interior: [{ x: 16, y: 64, z: 0 }],
    }))

    expect(loaded).toEqual(['0,0', '1,0'])
  })
})
