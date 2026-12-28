import { PositionAxis, WorldId, position } from '@nerima-games/mc-kernel'
import { makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { NoiseSeed } from '@nerima-games/mc-worldgen'
import {
  EndDragonOwnerSnapshotSchema,
  GAMEPLAY_END_DRAGON_OWNER_ID,
  endCrystalsForSeed,
  initialEndDragonOwner,
  makeReplicatedEnderDragonEncounterRuntime,
  type EndCrystal,
} from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import {
  destroyedEndCrystalIds,
  endCrystalBounds,
  endCrystalOnRay,
  endCrystalRenderDescriptors,
  placeEndCrystals,
  standingEndCrystals,
} from '../apps/web/end-crystals'
import { createHostEndPortalState, snapshotHostEndState } from '../apps/web/entrypoints/host-game-events'
import { restoreHostEndCrystals } from '../apps/web/entrypoints/host-world'
import type { SessionState } from '../apps/web/session-persistence'
import { sessionState } from './fixtures/session-state'

const SEED = 20260728
const CRYSTALS = endCrystalsForSeed(NoiseSeed(SEED))

const makeEnd = async () => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('end-crystals-test'),
    owners: [{
      ownerId: GAMEPLAY_END_DRAGON_OWNER_ID,
      schema: EndDragonOwnerSnapshotSchema,
      initialState: initialEndDragonOwner(),
    }],
    dimensions: ['end'],
    chunkStores: { forDimension: () => { throw new Error('no chunk is read') } },
  }))
  const enderDragonEncounter = await Effect.runPromise(makeReplicatedEnderDragonEncounterRuntime(coordinator))
  const failBoot = vi.fn()
  const restore = (state: SessionState | undefined, isMultiplayer = false) =>
    restoreHostEndCrystals({ state, seed: SEED, isMultiplayer, gameplayState: { enderDragonEncounter }, coordinator }, failBoot)
  return { coordinator, enderDragonEncounter, failBoot, restore }
}

const saveOf = (destroyedCrystals: ReadonlyArray<string>, dragon = sessionState(SEED).end.dragon): SessionState => ({
  ...sessionState(SEED),
  end: snapshotHostEndState(createHostEndPortalState(Option.none()), dragon, destroyedCrystals),
})

describe('End crystals', () => {
  it('stands one crystal on every spike of a new world', async () => {
    const end = await makeEnd()

    expect(end.restore(undefined)?.destroyedIds()).toEqual([])

    expect(Effect.runSync(standingEndCrystals(end.coordinator)).map(({ id, position: at }) => ({ id, at })))
      .toEqual(CRYSTALS.map(({ id, position: at }) => ({ id, at })))
    expect(CRYSTALS).toHaveLength(10)
    expect(end.failBoot).not.toHaveBeenCalled()
  })

  it('keeps destroyed crystals destroyed across a save without touching the dragon', async () => {
    const before = await makeEnd()
    const saving = before.restore(undefined)
    const kept = CRYSTALS[3]!.id
    // All but one, so that wherever the dragon is, a crystal linked to it is among them.
    const lost = CRYSTALS.map(({ id }) => id).filter((id) => id !== kept)
    for (const id of lost) Effect.runSync(before.enderDragonEncounter.destroyEndCrystal(id))
    expect(saving?.destroyedIds()).toEqual(lost)

    const wounded = { ...sessionState(SEED).end.dragon, health: 120 }
    const after = await makeEnd()
    const saved = saveOf(saving?.destroyedIds() ?? [], wounded)
    expect(Effect.runSync(after.enderDragonEncounter.restore(saved.end.dragon))).toBe(true)
    expect(after.restore(saved)?.destroyedIds()).toEqual(lost)

    const standing = Effect.runSync(standingEndCrystals(after.coordinator)).map(({ id }) => id)
    expect(standing).toEqual([kept])
    expect(Effect.runSync(after.enderDragonEncounter.snapshot)).toEqual(wounded)
    expect(Effect.runSync(after.enderDragonEncounter.drainEvents)).toEqual([])
  })

  it('stands every crystal for a save written before crystals and ignores an id without a spike', async () => {
    const old = await makeEnd()
    expect(old.restore(sessionState(SEED))?.destroyedIds()).toEqual([])
    expect(Effect.runSync(standingEndCrystals(old.coordinator))).toHaveLength(10)

    const moved = await makeEnd()
    expect(moved.restore(saveOf(['end-crystal:0:0']))?.destroyedIds()).toEqual([])
    expect(Effect.runSync(standingEndCrystals(moved.coordinator))).toHaveLength(10)
    expect(moved.failBoot).not.toHaveBeenCalled()
  })

  it('stands and draws none in a server session, and keeps the saved list', async () => {
    const end = await makeEnd()

    expect(end.restore(saveOf(['end-crystal:42:0']), true)?.destroyedIds()).toEqual(['end-crystal:42:0'])

    expect(Effect.runSync(standingEndCrystals(end.coordinator))).toEqual([])
    expect(Effect.runSync(endCrystalRenderDescriptors(end.coordinator, 'end'))).toEqual([])
  })

  it.each(['registerEndCrystals', 'destroyEndCrystal'] as const)('fails the boot when %s is unavailable', async (operation) => {
    const { coordinator, enderDragonEncounter } = await makeEnd()
    const failBoot = vi.fn()

    const restored = restoreHostEndCrystals({
      state: saveOf([CRYSTALS[0]!.id]),
      seed: SEED,
      isMultiplayer: false,
      gameplayState: {
        enderDragonEncounter: {
          ...enderDragonEncounter,
          [operation]: () => Effect.succeed({ _tag: 'Rejected', reason: 'unavailable' }),
        },
      },
      coordinator,
    }, failBoot)

    expect(restored).toBeUndefined()
    expect(failBoot).toHaveBeenCalledExactlyOnceWith('End crystals could not be placed', 'unavailable')
  })

  it('draws the standing crystals in the End only', async () => {
    const end = await makeEnd()
    end.restore(undefined)
    Effect.runSync(placeEndCrystals(end.enderDragonEncounter, SEED, [CRYSTALS[0]!.id]))

    const drawn = Effect.runSync(endCrystalRenderDescriptors(end.coordinator, 'end'))
    expect(drawn).toHaveLength(9)
    expect(drawn[0]).toEqual({
      id: CRYSTALS[1]!.id,
      kind: 'end_crystal',
      category: 'hostile',
      feetPosition: { x: CRYSTALS[1]!.position.x, y: CRYSTALS[1]!.position.y, z: CRYSTALS[1]!.position.z },
    })
    expect(Effect.runSync(endCrystalRenderDescriptors(end.coordinator, 'overworld'))).toEqual([])
    expect(Effect.runSync(destroyedEndCrystalIds(end.coordinator))).toEqual([CRYSTALS[0]!.id])
  })

  it('leaves the save field out until a crystal is destroyed', () => {
    expect(saveOf([]).end).not.toHaveProperty('destroyedCrystals')
    expect(saveOf(['end-crystal:42:0']).end.destroyedCrystals).toEqual(['end-crystal:42:0'])
  })
})

describe('End crystal aim', () => {
  const crystalAt = (x: number, y: number, z: number): EndCrystal => ({
    ...CRYSTALS[0]!,
    destroyed: false,
    position: { ...CRYSTALS[0]!.position, ...position(PositionAxis(x), PositionAxis(y), PositionAxis(z)) },
  })
  const crystal = crystalAt(0, 70, 0)
  const north = { x: 0, y: 0, z: -1 }

  it('boxes one block to each side of the middle and two blocks up', () => {
    expect(endCrystalBounds(crystal)).toEqual({ minX: -1, minY: 70, minZ: -1, maxX: 1, maxY: 72, maxZ: 1 })
  })

  it.each([
    ['straight ahead', { x: 0, y: 71, z: 4 }, north, 3],
    ['from inside the box', { x: 0, y: 71, z: 0 }, north, 0],
    ['from below at a slant', { x: 0, y: 67, z: 4 }, { x: 0, y: Math.SQRT1_2, z: -Math.SQRT1_2 }, 3 * Math.SQRT2],
  ] as const)('meets the box %s', (_name, origin, direction, distance) => {
    expect(endCrystalOnRay([crystal], origin, direction, 5)?.distance).toBeCloseTo(distance)
  })

  it.each([
    ['beside the box', { x: 1.5, y: 71, z: 4 }, north],
    ['above the box', { x: 0, y: 72.5, z: 4 }, north],
    ['facing away', { x: 0, y: 71, z: 4 }, { x: 0, y: 0, z: 1 }],
    ['out of reach', { x: 0, y: 71, z: 6.5 }, north],
  ] as const)('misses the box %s', (_name, origin, direction) => {
    expect(endCrystalOnRay([crystal], origin, direction, 5)).toBeUndefined()
  })

  it('takes the nearest of the crystals on the ray', () => {
    const near = crystalAt(0, 70, 3)
    expect(endCrystalOnRay([crystal, near], { x: 0, y: 71, z: 5 }, north, 10)?.crystal).toBe(near)
    expect(endCrystalOnRay([near, crystal], { x: 0, y: 71, z: 5 }, north, 10)?.crystal).toBe(near)
  })
})
