import { position, PositionAxis, WorldId } from '@nerima-games/mc-kernel'
import {
  makeWorldCommitCoordinator,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  WorldRevisionConflict,
  type RemoveAtResult,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
  makeInMemoryWorld,
  totalOf,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import { Deferred, Effect, Exit, Fiber } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHostQaFrameBoundary } from '../apps/web/entrypoints/host-qa'
import { makeFrameBoundary, makeFrameBoundaryQueue } from '../apps/web/frame-boundary-queue'
import { makeOwnerBackedWorld, type OwnerBackedWorld } from '../apps/web/owner-backed-services'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const ownerIds = {
  player: GAMEPLAY_PLAYER_OWNER_ID,
  playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  vitals: GAMEPLAY_VITALS_OWNER_ID,
  entities: GAMEPLAY_ENTITIES_OWNER_ID,
}

const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

type Harness = Readonly<{
  coordinator: WorldCommitCoordinatorApi
  view: OwnerBackedWorld
  /** The next view commit stops after the view read its revision, until `resume`. */
  pauseNextCommit: () => Readonly<{ reached: Effect.Effect<void>; resume: () => void }>
}>

const makeHarness = async (): Promise<Harness> => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('frame-boundary-queue-test'),
    owners: gameplayOwnerRegistrations(),
  }))
  const world = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  let pause: Effect.Effect<void> = Effect.void
  const view = await Effect.runPromise(makeOwnerBackedWorld({
    coordinator: {
      revision: coordinator.revision,
      snapshot: coordinator.snapshot,
      commit: (request) =>
        Effect.andThen(
          Effect.suspend(() => {
            const current = pause
            pause = Effect.void
            return current
          }),
          coordinator.commit(request),
        ),
    },
    world,
    ownerIds,
  }))
  const pauseNextCommit = () => {
    const reached = Effect.runSync(Deferred.make<void>())
    const resume = Effect.runSync(Deferred.make<void>())
    pause = Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(resume))
    return {
      reached: Deferred.await(reached),
      resume: () => {
        Effect.runSync(Deferred.succeed(resume, undefined))
      },
    }
  }
  return { coordinator, view, pauseNextCommit }
}

const ownerStone = (coordinator: WorldCommitCoordinatorApi) =>
  totalOf(
    Effect.runSync(coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots,
    'stone',
  )

const ownerHead = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.runSync(coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    .state.equipment.slots.head?.item

const ownerFeet = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.runSync(coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition

// A DOM handler in the shape of main.ts: write the inventory, then act on the
// write's result (here, record what the UI would show).
const dropTwoStone = (view: OwnerBackedWorld, slotIndex: number, shown: Array<RemoveAtResult>) =>
  Effect.map(view.inventory.removeAt(slotIndex, 'stone', 2), (removal) => {
    shown.push(removal)
  })

type DropTwoStoneError = Effect.Error<ReturnType<typeof dropTwoStone>>

const seedStone = (view: OwnerBackedWorld): number => {
  Effect.runSync(view.inventory.add('stone', 5))
  return Effect.runSync(view.inventory.snapshot).slots.findIndex((stack) => stack?.item === 'stone')
}

describe('frame-boundary queue with owner-backed views', () => {
  it('holds a mid-frame handler write until the frame boundary, without a commit failure', async () => {
    const { coordinator, view, pauseNextCommit } = await makeHarness()
    const slotIndex = seedStone(view)
    const queue = makeFrameBoundaryQueue<DropTwoStoneError>()
    const shown: Array<RemoveAtResult> = []
    const frame = (x: number) => Effect.andThen(queue.drain, view.player.moveTo(at(x, 64, 0)))

    const paused = pauseNextCommit()
    const first = Effect.runFork(frame(1))
    await Effect.runPromise(paused.reached)
    queue.enqueue(dropTwoStone(view, slotIndex, shown))
    expect(ownerStone(coordinator)).toBe(5)
    expect(shown).toEqual([])
    paused.resume()
    await Effect.runPromise(Fiber.join(first))
    expect(ownerFeet(coordinator)).toMatchObject({ x: 1 })
    // The frame that was running does not pick the write up; the next boundary does.
    expect(ownerStone(coordinator)).toBe(5)

    await Effect.runPromise(frame(2))
    expect(ownerStone(coordinator)).toBe(3)
    expect(shown).toEqual([{ _tag: 'Removed', removed: 2 }])
    expect(ownerFeet(coordinator)).toMatchObject({ x: 2 })
  })

  it('control: the same handler committing directly mid-frame fails the frame with WorldRevisionConflict', async () => {
    const { coordinator, view, pauseNextCommit } = await makeHarness()
    const slotIndex = seedStone(view)
    const shown: Array<RemoveAtResult> = []
    const revisionBefore = Effect.runSync(coordinator.revision)

    const paused = pauseNextCommit()
    const frame = Effect.runFork(view.player.moveTo(at(1, 64, 0)))
    await Effect.runPromise(paused.reached)
    Effect.runSync(dropTwoStone(view, slotIndex, shown))
    expect(ownerStone(coordinator)).toBe(3)
    paused.resume()
    const failure = await Effect.runPromise(Effect.flip(Fiber.join(frame)))
    expect(failure).toBeInstanceOf(WorldRevisionConflict)
    expect(failure).toMatchObject({ expected: revisionBefore, actual: revisionBefore + 1 })
    expect(ownerFeet(coordinator)).toMatchObject({ x: 0 })
  })
})

// One macrotask: long enough for any fiber that could run to have run.
const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

describe('frame boundary with routed handlers', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('queues an inventory click made mid-frame and applies it at the next frame boundary', async () => {
    const { coordinator, view, pauseNextCommit } = await makeHarness()
    Effect.runSync(view.inventory.add('iron_helmet', 1))
    const slotIndex = Effect.runSync(view.inventory.snapshot).slots.findIndex((stack) => stack?.item === 'iron_helmet')
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    // The player-ui-runtime listeners over the owner-backed inventory view, wired as main.ts wires them.
    const ui = createPlayerUiRuntimeHarness({
      deferToFrameBoundary: (work) => { boundary.enqueue(Effect.sync(work)) },
      inventoryService: view.inventory,
      worldInventory: view.inventory,
      inventoryStorageSnapshot: view.inventory.storageSnapshot,
      getInventorySnapshot: () => view.inventory.snapshot,
      getMultiplayer: () => false,
    })
    ui.runtime.installInventoryListeners()
    ui.runtime.setInventoryOpen(true, 'player')
    const helmet = ui.makeSlot('hotbar', slotIndex)
    const frame = (x: number) => boundary.frame(view.player.moveTo(at(x, 64, 0)))

    const paused = pauseNextCommit()
    const first = Effect.runFork(frame(1))
    await Effect.runPromise(paused.reached)
    ui.elements.inventoryParent.dispatch('click', helmet, { shiftKey: true })
    expect(ownerHead(coordinator)).toBeUndefined()
    expect(ui.elements.body.getAttribute('data-equipment-action')).toBeNull()
    paused.resume()
    // A direct equip here would have moved the revision under the frame (see the control test).
    expect(Exit.isSuccess(await Effect.runPromise(Fiber.await(first)))).toBe(true)
    expect(ownerFeet(coordinator)).toMatchObject({ x: 1 })
    expect(ownerHead(coordinator)).toBeUndefined()

    await Effect.runPromise(frame(2))
    expect(ownerHead(coordinator)).toBe('iron_helmet')
    expect(ui.elements.body.getAttribute('data-equipment-action')).toBe('accepted')
    expect(ownerFeet(coordinator)).toMatchObject({ x: 2 })
  })

  it('holds a hidden-tab drain until the frame that holds the lock ends', async () => {
    const { coordinator, view, pauseNextCommit } = await makeHarness()
    const slotIndex = seedStone(view)
    const boundary = Effect.runSync(makeFrameBoundary<DropTwoStoneError>())
    const shown: Array<RemoveAtResult> = []

    const paused = pauseNextCommit()
    const frame = Effect.runFork(boundary.frame(view.player.moveTo(at(1, 64, 0))))
    await Effect.runPromise(paused.reached)
    // The pump's order: queue the work, then drain outside the frame.
    boundary.enqueue(dropTwoStone(view, slotIndex, shown))
    const pump = Effect.runFork(boundary.drainOutsideFrame)
    await settle()
    expect(pump.pollUnsafe()).toBeUndefined()
    expect(ownerStone(coordinator)).toBe(5)
    expect(shown).toEqual([])

    paused.resume()
    expect(Exit.isSuccess(await Effect.runPromise(Fiber.await(frame)))).toBe(true)
    await Effect.runPromise(Fiber.join(pump))
    expect(ownerFeet(coordinator)).toMatchObject({ x: 1 })
    expect(ownerStone(coordinator)).toBe(3)
    expect(shown).toEqual([{ _tag: 'Removed', removed: 2 }])
  })

  it('resumes an atFrameBoundary caller with its outcome without failing the drain', async () => {
    type Failure = Readonly<{ _tag: 'Failure' }>
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const succeeded = Effect.runFork(boundary.atFrameBoundary(Effect.succeed(7)))
    const failed = Effect.runFork(boundary.atFrameBoundary(Effect.fail<Failure>({ _tag: 'Failure' })))
    await settle()
    expect(succeeded.pollUnsafe()).toBeUndefined()
    expect(failed.pollUnsafe()).toBeUndefined()

    await Effect.runPromise(boundary.frame(Effect.void))
    expect(await Effect.runPromise(Fiber.join(succeeded))).toBe(7)
    expect(await Effect.runPromise(Effect.flip(Fiber.join(failed)))).toEqual({ _tag: 'Failure' })
  })
})

describe('frame-boundary queue', () => {
  type Failure = Readonly<{ _tag: 'Failure'; id: string }>

  it('runs queued writes in enqueue order and leaves nothing behind', () => {
    const queue = makeFrameBoundaryQueue<never>()
    const ran: Array<string> = []
    queue.enqueue(Effect.sync(() => ran.push('a')))
    queue.enqueue(Effect.sync(() => ran.push('b')))
    Effect.runSync(queue.drain)
    Effect.runSync(queue.drain)
    expect(ran).toEqual(['a', 'b'])
  })

  it('fails the drain with the typed error and keeps the unrun writes in order for the next drain', () => {
    const queue = makeFrameBoundaryQueue<Failure>()
    const ran: Array<string> = []
    queue.enqueue(Effect.sync(() => ran.push('a')))
    queue.enqueue(Effect.fail({ _tag: 'Failure', id: 'b' }))
    queue.enqueue(Effect.sync(() => ran.push('c')))
    expect(Effect.runSync(Effect.flip(queue.drain))).toEqual({ _tag: 'Failure', id: 'b' })
    expect(ran).toEqual(['a'])
    queue.enqueue(Effect.sync(() => ran.push('d')))
    Effect.runSync(queue.drain)
    expect(ran).toEqual(['a', 'c', 'd'])
  })

  it('defers a write enqueued by a queued write to the next drain', () => {
    const queue = makeFrameBoundaryQueue<never>()
    const ran: Array<string> = []
    queue.enqueue(Effect.sync(() => {
      ran.push('outer')
      queue.enqueue(Effect.sync(() => ran.push('inner')))
    }))
    Effect.runSync(queue.drain)
    expect(ran).toEqual(['outer'])
    Effect.runSync(queue.drain)
    expect(ran).toEqual(['outer', 'inner'])
  })
})

describe('early QA drain', () => {
  it('runs preceding DOM work before QA, outside a frame that holds the lock', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const events: Array<string> = []
    const frame = Effect.runFork(boundary.frame(Effect.gen(function* () {
      events.push('frame-start')
      yield* Deferred.succeed(entered, undefined)
      yield* Deferred.await(release)
      events.push('frame-end')
    })))
    await Effect.runPromise(Deferred.await(entered))
    boundary.enqueue(Effect.sync(() => events.push('dom')))
    const qa = Effect.runFork(boundary.atFrameBoundary(Effect.sync(() => events.push('qa')), () => {
      Effect.runFork(boundary.drainOutsideFrame)
    }))
    await settle()
    expect(events).toEqual(['frame-start'])
    Effect.runSync(Deferred.succeed(release, undefined))
    await Effect.runPromise(Fiber.join(frame))
    await Effect.runPromise(Fiber.join(qa))
    await Effect.runPromise(boundary.frame(Effect.sync(() => events.push('next-frame'))))
    expect(events).toEqual(['frame-start', 'frame-end', 'dom', 'qa', 'next-frame'])
  })

  it('defers re-enqueued work and serializes simultaneous drains', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const events: Array<string> = []
    boundary.enqueue(Effect.gen(function* () {
      events.push('first')
      boundary.enqueue(Effect.sync(() => events.push('later')))
      yield* Deferred.succeed(entered, undefined)
      yield* Deferred.await(release)
    }))
    const first = Effect.runFork(boundary.drainOutsideFrame)
    await Effect.runPromise(Deferred.await(entered))
    const second = Effect.runFork(boundary.drainOutsideFrame)
    await settle()
    expect(events).toEqual(['first'])
    Effect.runSync(Deferred.succeed(release, undefined))
    await Effect.runPromise(Fiber.join(first))
    await Effect.runPromise(Fiber.join(second))
    expect(events).toEqual(['first', 'later'])
  })

  it('fails waiting QA when earlier work fails and preserves later writes', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<string>())
    const events: Array<string> = []
    boundary.enqueue(Effect.fail('failed write'))
    const qa = Effect.runFork(boundary.atFrameBoundary(Effect.sync(() => events.push('qa'))))
    await settle()
    boundary.enqueue(Effect.sync(() => events.push('later')))
    expect(await Effect.runPromise(Effect.flip(boundary.drainOutsideFrame))).toBe('failed write')
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(qa)))).toBe(true)
    await Effect.runPromise(boundary.drainOutsideFrame)
    expect(events).toEqual(['later'])
  })

  it('rejects pending and future QA on close and does not drain queued work', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const frame = Effect.runFork(boundary.frame(Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release))))
    await Effect.runPromise(Deferred.await(entered))
    const work = vi.fn()
    const qa = Effect.runFork(boundary.atFrameBoundary(Effect.sync(work)))
    await settle()
    const drain = Effect.runFork(boundary.drainOutsideFrame)
    boundary.close()
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(qa)))).toBe(true)
    expect(Exit.isFailure(await Effect.runPromise(Effect.exit(boundary.atFrameBoundary(Effect.sync(work)))))).toBe(true)
    expect(() => boundary.enqueue(Effect.void)).toThrow('Frame boundary stopped')
    Effect.runSync(Deferred.succeed(release, undefined))
    await Effect.runPromise(Fiber.join(frame))
    await Effect.runPromise(Fiber.join(drain))
    expect(Exit.isFailure(await Effect.runPromise(Effect.exit(boundary.frame(Effect.sync(work)))))).toBe(true)
    expect(work).not.toHaveBeenCalled()
  })

  it('settles waiting QA if a drain is interrupted', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const entered = Effect.runSync(Deferred.make<void>())
    const ran = vi.fn()
    boundary.enqueue(Effect.andThen(Deferred.succeed(entered, undefined), Effect.never))
    const qa = Effect.runFork(boundary.atFrameBoundary(Effect.sync(ran)))
    await settle()
    const drain = Effect.runFork(boundary.drainOutsideFrame)
    await Effect.runPromise(Deferred.await(entered))
    await Effect.runPromise(Fiber.interrupt(drain))
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(qa)))).toBe(true)
    await Effect.runPromise(boundary.drainOutsideFrame)
    expect(ran).not.toHaveBeenCalled()
  })

  it('does not run a queued QA operation after its caller is interrupted', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const ran = vi.fn()
    const qa = Effect.runFork(boundary.atFrameBoundary(Effect.sync(ran)))
    await settle()
    await Effect.runPromise(Fiber.interrupt(qa))
    await Effect.runPromise(boundary.drainOutsideFrame)
    expect(ran).not.toHaveBeenCalled()
  })

  it('yields one macrotask between consecutive QA operations', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const qa = createHostQaFrameBoundary(boundary, vi.fn(), vi.fn())
    const events: Array<string> = []
    const first = qa.atFrameBoundary(() => {
      events.push('qa-1')
      // Queued by the operation itself, so it can only run before the caller's
      // await resumes if the completion yields a macrotask.
      setTimeout(() => { events.push('macrotask') }, 0)
      return 'first'
    })
    expect(await first).toBe('first')
    events.push('qa-1-resolved')
    await qa.atFrameBoundary(() => { events.push('qa-2') })
    expect(events).toEqual(['qa-1', 'macrotask', 'qa-1-resolved', 'qa-2'])
  })

  it('yields before reporting a failed QA operation', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const qa = createHostQaFrameBoundary(boundary, vi.fn(), vi.fn())
    const events: Array<string> = []
    const result = await Effect.runPromise(Effect.exit(qa.atFrameBoundaryEffect(Effect.andThen(
      Effect.sync(() => { setTimeout(() => { events.push('macrotask') }, 0) }),
      Effect.fail('failed'),
    ))))
    expect(Exit.isFailure(result)).toBe(true)
    expect(events).toEqual(['macrotask'])
  })

  it('yields before an interrupted QA caller finishes', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const qa = createHostQaFrameBoundary(boundary, vi.fn(), vi.fn())
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const frame = Effect.runFork(boundary.frame(Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release))))
    await Effect.runPromise(Deferred.await(entered))
    const caller = Effect.runFork(qa.atFrameBoundaryEffect(Effect.void))
    await settle()
    const events: Array<string> = []
    setTimeout(() => { events.push('macrotask') }, 0)
    await Effect.runPromise(Fiber.interrupt(caller))
    const result = await Effect.runPromise(Fiber.await(caller))
    expect(Exit.isFailure(result)).toBe(true)
    expect(events).toEqual(['macrotask'])
    Effect.runSync(Deferred.succeed(release, undefined))
    await Effect.runPromise(Fiber.join(frame))
  })
})

describe('inventory close from a DOM handler mid-frame', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('closes a screen queued from a non-frame caller only after the frame releases the permit', async () => {
    const { coordinator, view } = await makeHarness()
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const ui = createPlayerUiRuntimeHarness({
      deferToFrameBoundary: (work) => { boundary.enqueue(Effect.sync(work)) },
      inventoryService: view.inventory,
      worldInventory: view.inventory,
      inventoryStorageSnapshot: view.inventory.storageSnapshot,
      getInventorySnapshot: () => view.inventory.snapshot,
      getMultiplayer: () => false,
    })
    ui.runtime.installInventoryListeners()
    ui.runtime.setInventoryOpen(true, 'player')

    // commitFromSnapshot holds the one coordinator permit across its builder.
    const reached = Effect.runSync(Deferred.make<void>())
    const resume = Effect.runSync(Deferred.make<void>())
    const held = Effect.runFork(coordinator.commitFromSnapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
      () => Effect.andThen(
        Deferred.succeed(reached, undefined),
        Effect.andThen(Deferred.await(resume), Effect.fail('released')),
      ),
    ))
    await Effect.runPromise(Deferred.await(reached))
    // The non-frame caller (network handler, pause menu) queues the close; it must not run now.
    expect(() => boundary.enqueue(Effect.sync(() => ui.runtime.setInventoryOpen(false)))).not.toThrow()
    expect(ui.elements.inventoryParent.hidden).toBe(false)
    Effect.runSync(Deferred.succeed(resume, undefined))
    await Effect.runPromise(Fiber.await(held))
    await Effect.runPromise(boundary.drainOutsideFrame)
    expect(ui.elements.inventoryParent.hidden).toBe(true)
  })
})
