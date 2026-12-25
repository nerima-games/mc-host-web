import { emptySessionFields } from './fixtures/u9-session'
import { Effect, Option, Result, Schema } from 'effect'
import { CropSnapshotSchema, emptyBrewingState } from '@nerima-games/mc-sim'
import { emptyStatusEffectState, makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { describe, expect, it } from 'vitest'
import { asBlockPosition, createHostRedstoneState, leverKeyOf } from '../apps/web/entrypoints/host-redstone'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, type SessionHead } from '../apps/web/session-persistence'

describe('host redstone state', () => {
  it('starts with no bookkeeping when no session is loaded', () => {
    const state = createHostRedstoneState(Option.none())

    expect(state.leverStates.size).toBe(0)
    expect(state.redstoneOutputs.size).toBe(0)
    expect(state.poweredRails.size).toBe(0)
    expect(state.pressurePlateOccupancy.size).toBe(0)
    expect(state.redstoneLampTransitionLog.size).toBe(0)
  })

  it('restores saved levers and outputs by dimension and position', async () => {
    const outputs = [{ dimension: 'overworld', position: { x: 3, y: 64, z: -2 }, level: 11 }] as const
    const levers = [
      { dimension: 'overworld', position: { x: 1, y: 64, z: -2 }, active: true },
      { dimension: 'nether', position: { x: 1, y: 64, z: -2 }, active: false },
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
        redstone: { levers, outputs }, furnaces: [], portals: [],
        crops: await Effect.runPromise(Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] })),
        entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE,
        brewing: Result.getOrThrow(emptyBrewingState()), statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE,
      },
    }

    const state = createHostRedstoneState(Option.some(head))
    expect([...state.redstoneOutputs]).toEqual([['["overworld",3,64,-2]', outputs[0]]])
    expect([...state.leverStates]).toEqual([
      ['["overworld",1,64,-2]', levers[0]],
      ['["nether",1,64,-2]', levers[1]],
    ])
  })

  it('keys a lever by dimension and position', () => {
    expect(leverKeyOf({ dimension: 'nether', position: { x: 1, y: -2, z: 3 } })).toBe('["nether",1,-2,3]')
  })

  it('brands block cell coordinates without changing them', () => {
    const cell = asBlockPosition({ x: 4, y: 64, z: -7 })

    expect({ x: cell.x, y: cell.y, z: cell.z }).toEqual({ x: 4, y: 64, z: -7 })
  })
})
