import { describe, expect, it } from 'vitest'
import { Context, Effect } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { makeBrowserPreview } from '../apps/web/browser-preview'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { decodeSessionJournal } from '../apps/web/session-persistence'
import { sessionState } from './fixtures/session-state'

describe('pagehide during a frame', () => {
  it('finishes the yielded frame and includes its change in the journal', () => {
    const state = sessionState(1)
    let seed = 1
    const animation: { nextFrame?: FrameRequestCallback } = {}
    const { frameBoundary } = createHostFrameBoundary()
    const preview = Effect.runSync(makeBrowserPreview({
      container: {} as HTMLElement,
      canvas: {} as HTMLCanvasElement,
      scheduler: { request: (callback) => { animation.nextFrame = callback; return 1 }, cancel: () => {} },
      startRuntime: () => Effect.succeed({
        frame: () => frameBoundary.frame(Effect.gen(function* () {
          yield* Effect.yieldNow
          seed = 2
        })),
        stop: Effect.void,
      }),
    }))
    const handle = Effect.runSync(preview.start)
    const values = new Map<string, string>()
    const local = { setItem: (key: string, value: string) => { values.set(key, value) } } as Storage
    const saveState = createHostSaveState()
    const save = createHostSessionSave({
      archive: createChunkArchive(),
      onFailure: () => {},
      dimensionContexts: () => [],
      currentGeneration: saveState.dirtyGeneration.get,
      savedGeneration: saveState.savedGeneration,
      frameBoundary,
      snapshot: () => ({
        seed,
        owned: () => Effect.succeed({ dimension: state.dimension, player: state.player, storage: state.storage,
          vitals: state.vitals, entities: state.entities, crops: state.crops, maps: state.maps }),
        containerStorage: Effect.succeed(state.containerStorage),
        time: Effect.succeed(state.time),
        worldSpawn: Effect.succeed(state.worldSpawn),
        weather: Effect.succeed(state.weather),
        levers: () => state.redstone.levers,
        redstoneOutputs: Effect.succeed(state.redstone.outputs),
        furnaces: () => state.furnaces,
        portals: () => state.portals,
        villagers: () => state.villagers.residents,
        trades: Effect.succeed(state.villagers.trades),
        brewing: Effect.succeed(state.brewing),
        statusEffects: () => Effect.succeed(state.statusEffects),
        wither: () => state.wither,
        fishing: () => ({ result: 'idle', phase: 'idle', water: null }),
        vehicles: () => [],
        mountedVehicleId: () => undefined,
        end: () => state.end,
        statistics: Effect.succeed({ counters: {}, unlocked: [] }),
        endingSeen: () => false,
        enchantmentSeed: () => 1,
        customNames: new Map<string, string>(),
        deathDropDimension: () => undefined,
        respawn: () => null,
      }),
      sessionId: 'world',
      sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
      storageContext: Context.make(StoragePort, Effect.runSync(makeInMemoryStorage)),
      runStorage: Effect.runPromise,
      baseRevision: undefined,
      loadedSession: false,
      journalStorage: () => local,
      journalPersistent: true,
      worldLockHeld: () => true,
      journalEnabled: () => true,
      finishFrame: handle.finishFrame,
      quit: { progress: () => {}, saving: () => false },
      superseded: () => false,
    })
    save.startJournal()
    animation.nextFrame?.(100)
    expect(seed).toBe(1)
    save.pagehide()
    expect(seed).toBe(2)
    const journal = JSON.parse(values.get('tsumiki-lands:unload-journal:world') ?? 'null') as Parameters<typeof decodeSessionJournal>[2] & { revision: string }
    expect(Effect.runSync(decodeSessionJournal('world', journal.revision, journal)).state.seed).toBe(2)
    Effect.runSync(handle.stop)
  })
})
