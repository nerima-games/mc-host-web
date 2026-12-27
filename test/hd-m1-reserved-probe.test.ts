import { Context, Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { makeBrowserPreview } from '../apps/web/browser-preview'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { reportFrameFailure } from '../apps/web/entrypoints/host-preview'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { openSession, saveSession } from '../apps/web/session-persistence'
import { adoptUnloadJournal } from '../apps/web/unload-journal'
import { journalSnapshot } from './fixtures/journal-snapshot'
import { sessionState } from './fixtures/session-state'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const
const setup = async (wait: (blocked: Promise<void>) => Effect.Effect<void>) => {
  const direct = Context.make(StoragePort, Effect.runSync(makeInMemoryStorage))
  const run = <A, E>(effect: Effect.Effect<A, E, StoragePort>) => Effect.runPromise(Effect.provide(effect, direct))
  await run(saveSession({ sessionId: 'world', revision: 'base', metadata, state: sessionState(1), chunks: [] }))
  const values = new Map<string, string>()
  const writtenWhileHeld: Array<boolean> = []
  let held = true
  const local = {
    get length() { return values.size }, key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { writtenWhileHeld.push(held); values.set(k, v) },
    removeItem: (k: string) => { values.delete(k) },
  } as unknown as Storage
  const { frameBoundary } = createHostFrameBoundary()
  let resume = () => {}
  const blocked = new Promise<void>((r) => { resume = r })
  let seed = 1; let done = false; let crashed = false
  const failBoot = vi.fn(() => { crashed = true })
  const animation: { next?: FrameRequestCallback } = {}
  const preview = Effect.runSync(makeBrowserPreview({
    container: {} as HTMLElement, canvas: {} as HTMLCanvasElement,
    scheduler: { request: (cb) => { animation.next = cb; return 1 }, cancel: () => {} },
    startRuntime: () => Effect.succeed({
      frame: () => reportFrameFailure(frameBoundary.frame(Effect.gen(function* () { seed = 2; yield* wait(blocked); done = true })), failBoot as never),
      stop: Effect.void,
    }),
  }))
  const handle = Effect.runSync(preview.start)
  const page = new EventTarget()
  const visit = createHostWorldVisit({
    window: { addEventListener: page.addEventListener.bind(page), location: { reload: () => {} } as Location },
    sessionId: 'world', releaseWorld: () => { held = false },
  })
  const state = createHostSaveState()
  const save = createHostSessionSave({
    archive: createChunkArchive(), onFailure: () => {}, dimensionContexts: () => [],
    currentGeneration: state.dirtyGeneration.get, savedGeneration: state.savedGeneration, frameBoundary,
    snapshot: () => journalSnapshot(sessionState(seed), seed), sessionId: 'world', sessionMetadata: () => metadata,
    storageContext: direct, runStorage: Effect.runPromise, baseRevision: 'base', loadedSession: true,
    journalStorage: () => local, journalPersistent: true, worldLockHeld: () => held, journalEnabled: () => !crashed,
    finishFrame: handle.finishFrame, quit: { progress: () => {}, saving: () => false }, superseded: visit.superseded,
  })
  save.startJournal()
  visit.beforeRelease(save.pagehide)
  const next = async () => {
    await run(adoptUnloadJournal(() => local, 'world', () => true))
    return Option.getOrThrow(await run(openSession('world'))).head.state.seed
  }
  return { save, values, writtenWhileHeld, resume, failBoot, handle, next, done: () => done,
    frame: () => animation.next?.(100), pagehide: () => page.dispatchEvent(new Event('pagehide')) }
}
const promise = (blocked: Promise<void>) => Effect.promise(() => blocked)
const tick = () => new Promise((r) => setTimeout(r, 20))

describe('pagehide while a frame waits', () => {
  it('A: journals the change before the world is released, and still refuses the later save', async () => {
    const h = await setup(promise)
    h.frame()
    h.pagehide()
    const refused = h.save.requestSave().then(() => false, () => true)
    expect(h.writtenWhileHeld).toEqual([true])
    h.resume(); await tick()
    expect(await refused).toBe(true)
    expect(h.done()).toBe(false)
    expect(h.failBoot).not.toHaveBeenCalled()
    expect(await h.next()).toBe(2)
    await Effect.runPromise(h.handle.stop)
  })
  it('B: also when a save already waits for the frame', async () => {
    const h = await setup(promise)
    h.frame()
    const background = h.save.requestSave().then(() => 'saved', () => 'refused')
    await tick()
    h.pagehide()
    expect(h.writtenWhileHeld).toEqual([true])
    expect(await background).toBe('refused')
    expect(await h.next()).toBe(2)
  })
  it('C: also after beforeunload reserved a write', async () => {
    const h = await setup(promise)
    h.frame()
    expect(h.save.writeJournal()).toBe('reserved')
    h.pagehide()
    expect(h.writtenWhileHeld.length).toBeGreaterThan(0)
    expect(h.writtenWhileHeld).not.toContain(false)
    expect(await h.next()).toBe(2)
  })
  it('D: beforeunload and visibilitychange leave the waiting frame running', async () => {
    const h = await setup(promise)
    h.frame()
    expect(h.save.writeJournal()).toBe('reserved')
    h.resume(); await tick()
    expect(h.done()).toBe(true)
    expect(h.writtenWhileHeld).toEqual([true])
  })
  it('E (limit): an uninterruptible wait still leaves no journal and no late save', async () => {
    const h = await setup((blocked) => Effect.uninterruptible(promise(blocked)))
    h.frame()
    h.pagehide()
    const refused = h.save.requestSave().then(() => false, () => true)
    h.resume(); await tick()
    expect(await refused).toBe(true)
    expect(h.values.size).toBe(0)
    expect(await h.next()).toBe(1)
  })
})
