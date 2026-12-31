import { Context, Effect, Result, Scope } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createMutableState } from '../apps/web/mutable-state'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { startHostPreview } from '../apps/web/entrypoints/host-preview'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { createPlayerSessionRuntime } from '../apps/web/player-session-runtime'
import { journalSnapshot } from './fixtures/journal-snapshot'
import { sessionState } from './fixtures/session-state'

afterEach(() => { vi.unstubAllGlobals() })

const setup = async (count: number, beforeRelease: Promise<void> = Promise.resolve()) => {
  let pump = () => {}
  const cleanupOrder: string[] = []
  vi.stubGlobal('window', { setInterval: (f: () => void) => { pump = f; return 1 }, clearInterval: () => { cleanupOrder.push('timer') }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  vi.stubGlobal('document', { visibilityState: 'hidden', body: { setAttribute: () => {} } })
  const { frameBoundary } = createHostFrameBoundary()
  let synced = 0
  const failBoot = vi.fn()
  const entities = Array.from({ length: count }, (_, i) => [String(i), { _tag: 'living', entityId: i, entityType: 'zombie', at: { x: i, y: 64, z: 0 } }])
  const session = createPlayerSessionRuntime({
    getCurrentDimension: () => 'overworld', getLocalEntities: () => [], getAuthoritativeEntities: () => entities,
    getProjectileEntities: () => [], getExperienceOrbEntities: () => [], getEyeOfEnderEntities: () => [], getWitherEntities: () => [], getEndCrystalEntities: () => [],
    getRemotePlayers: () => [], getVillagerResidents: () => [], isCurrentChunkLoaded: () => Result.succeed(true),
    readLight: () => Effect.succeed({ _tag: 'Light', block: 0, sky: 15 }), getEndDragonPhase: () => 'dead',
    getEndDragonPosition: () => ({ x: 0, y: 0, z: 0 }), getVehicles: () => [],
    syncEntities: () => Effect.sync(() => { synced += 1 }),
  } as never)
  const stage = { run: () => Effect.void }
  let finishFrame = () => {}
  const state = createHostSaveState()
  const values = new Map<string, string>()
  const save = createHostSessionSave({
    archive: createChunkArchive(), onFailure: () => {}, dimensionContexts: () => [],
    currentGeneration: state.dirtyGeneration.get, savedGeneration: state.savedGeneration, frameBoundary,
    snapshot: () => journalSnapshot(sessionState(1), 2), sessionId: 'world',
    sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
    storageContext: Context.make(StoragePort, Effect.runSync(makeInMemoryStorage)), runStorage: Effect.runPromise,
    baseRevision: undefined, loadedSession: false,
    journalStorage: () => ({ setItem: (k: string, v: string) => { values.set(k, v) } }) as Storage, journalPersistent: true,
    worldLockHeld: () => true, journalEnabled: () => !failBoot.mock.calls.length, finishFrame: () => finishFrame(),
    quit: { progress: () => {}, saving: () => false }, superseded: () => false,
  })
  save.startJournal()
  const gameplayScope = Effect.runSync(Scope.make())
  Effect.runSync(Scope.addFinalizer(gameplayScope, Effect.sync(() => { cleanupOrder.push('debug') })))
  const preview = await startHostPreview({
    container: {}, canvas: {}, frameBoundary, inbound: stage, outbound: stage, drainMultiplayerInbound: () => Effect.void,
    drainCraftingInbound: () => {}, drainAnvilInbound: () => {}, drainEnchantingInbound: () => {}, drainPlayerDamageInbound: () => {},
    syncRenderedEntities: session.syncRenderedEntities, enqueueMultiplayerPlayerMove: () => {}, failBoot, stopPreview: () => {},
    bootOwnsGameplayScope: createMutableState(true), gameplayScope,
    releaseWorld: async () => { await beforeRelease; cleanupOrder.push('world-lock') },
    disposeQaSurface: () => { cleanupOrder.push('qa') }, tick: Effect.void, requestBackgroundFlush: () => {},
    disposeMultiplayer: () => {}, disposeRuntime: () => {},
  } as never)
  finishFrame = preview.finishFrame
  return { pump: () => pump(), save, values, synced: () => synced, failBoot, preview, cleanupOrder }
}

describe('hidden pump', () => {
  it('waits for world release before completing preview shutdown', async () => {
    let release = (): void => {}
    const pending = new Promise<void>((resolve) => { release = resolve })
    const h = await setup(0, pending)
    let stopped = false
    const closing = h.preview.stop().then(() => { stopped = true })
    await vi.waitFor(() => expect(h.cleanupOrder).toContain('qa'))
    expect(stopped).toBe(false)
    expect(h.cleanupOrder).not.toContain('world-lock')
    release()
    await closing
    expect(h.cleanupOrder.at(-1)).toBe('world-lock')
  })

  it('releases the world lock after preview resources', async () => {
    const h = await setup(0)
    await h.preview.stop()
    expect(h.cleanupOrder.filter((item) => item !== 'timer')).toEqual(['qa', 'debug', 'world-lock'])
    expect(h.cleanupOrder.lastIndexOf('timer')).toBeGreaterThanOrEqual(0)
    expect(h.cleanupOrder.lastIndexOf('timer')).toBeLessThan(h.cleanupOrder.indexOf('world-lock'))
  })

  it('writes the journal at pagehide during a pump with 1000 entities', async () => {
    const h = await setup(1000)
    h.pump()
    h.save.pagehide()
    expect(h.values.size).toBe(1)
    expect(h.failBoot).not.toHaveBeenCalled()
  })
})
