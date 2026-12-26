import { describe, expect, it } from 'vitest'
import { Context, Deferred, Effect, Option } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { openSession } from '../apps/web/session-persistence'
import { adoptUnloadJournal } from '../apps/web/unload-journal'
import { sessionState } from './fixtures/session-state'

const fixture = (onResidents: () => void = () => {}) => {
  const state = sessionState(1)
  const storage = Effect.runSync(makeInMemoryStorage)
  const entered = Effect.runSync(Deferred.make<void>())
  const resume = Effect.runSync(Deferred.make<void>())
  const values = new Map<string, string>()
  const local = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  } as Storage
  const saveState = createHostSaveState()
  const { frameBoundary } = createHostFrameBoundary()
  let seed = 1
  let generation = 0
  const save = createHostSessionSave({
    archive: createChunkArchive(),
    onFailure: () => {},
    dimensionContexts: () => { onResidents(); return [] },
    currentGeneration: () => generation,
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
    storageContext: Context.make(StoragePort, {
      ...storage,
      commitBatch: (mutations) => Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined)
        yield* Deferred.await(resume)
        return yield* storage.commitBatch(mutations)
      }),
    }),
    runStorage: Effect.runPromise,
    baseRevision: undefined,
    loadedSession: false,
    journalStorage: () => local,
    journalPersistent: true,
    worldLockHeld: () => true,
    journalEnabled: () => true,
    finishFrame: () => {},
    quit: { progress: () => {}, saving: () => false },
    superseded: () => false,
  })
  save.startJournal()
  return { save, storage, local, entered, resume, change: (value: number) => { seed = value; generation += 1 } }
}

describe('journal and save snapshots', () => {
  it('adopts a journal written after a save captured its state and before its commit', async () => {
    const { save, storage, local, entered, resume, change } = fixture()
    const saving = save.requestSave()
    await Effect.runPromise(Deferred.await(entered))
    change(2)
    expect(save.writeJournal()).toBe('written')
    Effect.runSync(Deferred.succeed(resume, undefined))
    await saving
    expect(local.getItem('tsumiki-lands:unload-journal:world')).not.toBeNull()
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.state.seed).toBe(2)
  })

  it('does not apply an older journal after the save captures a newer state', async () => {
    let intervene = () => {}
    const current = fixture(() => intervene())
    intervene = () => {
      intervene = () => {}
      current.change(2)
      expect(current.save.writeJournal()).toBe('written')
      current.change(3)
    }
    const saving = current.save.requestSave()
    await Effect.runPromise(Deferred.await(current.entered))
    Effect.runSync(Deferred.succeed(current.resume, undefined))
    await saving
    expect(current.local.getItem('tsumiki-lands:unload-journal:world')).toBeNull()
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, current.storage))))
    expect(opened.head.state.seed).toBe(3)
  })
})
