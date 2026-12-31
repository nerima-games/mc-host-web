import { WorldId } from '@nerima-games/mc-kernel'
import { readFileSync } from 'node:fs'
import { decodeSave } from '@nerima-games/mc-save'
import { emptyBrewingState, itemStack, makeBrewingService, makeWorldCommitCoordinator, setBrewingBottle, type BrewingState, WorldCommitCoordinator, WorldRevisionConflict } from '@nerima-games/mc-sim'
import { GAMEPLAY_BREWING_OWNER_ID, gameplayOwnerRegistrations } from '@nerima-games/mx-gameplay'
import { Effect, Exit, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { makeBrewingStands } from '../apps/web/brewing-stands'
import { SESSION_FORMAT } from '../apps/web/session-persistence'

const at = { x: 1, y: 64, z: 2 }
const other = { x: 2, y: 64, z: 2 }
const bottle = Result.getOrThrow(itemStack('water_bottle', 1))
const ingredient = Result.getOrThrow(itemStack('nether_wart', 1))
const empty = () => Result.getOrThrow(emptyBrewingState())
const withBottle = (): BrewingState => Result.getOrThrow(setBrewingBottle(empty(), 0, bottle))

const setup = () => {
  const coordinator = Effect.runSync(makeWorldCommitCoordinator({ world: WorldId('brewing-stands-test'), owners: gameplayOwnerRegistrations() }))
  const service = Effect.runSync(makeBrewingService(GAMEPLAY_BREWING_OWNER_ID))
  return { coordinator, service }
}

describe('brewing stands', () => {
  it('transfers the contents encoded by the v24 writer to only the first stand', () => {
    const envelope = JSON.parse(readFileSync(new URL('../e2e/fixtures/brew-v24.json', import.meta.url), 'utf8'))
    expect(envelope.version).toBe(24)
    const loaded = Effect.runSync(decodeSave(SESSION_FORMAT, envelope))
    expect(loaded.state.brewing.unplaced?.bottles[0]?.item).toBe('water_bottle')
    expect(loaded.state.brewing.unplaced?.ingredient?.count).toBe(2)
    expect(loaded.state.brewing.unplaced?.fuel?.count).toBe(3)
    const stands = makeBrewingStands(loaded.state.brewing)
    const { coordinator, service } = setup()
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    Effect.runSync(stands.bind('overworld', other, service, coordinator))
    const saved = Effect.runSync(stands.snapshot(service, coordinator))
    expect(saved.unplaced).toBeUndefined()
    expect(saved.stands).toHaveLength(1)
    expect(saved.stands[0]?.position).toEqual(at)
    expect(saved.stands[0]?.state.bottles[0]?.item).toBe('water_bottle')
    expect(saved.stands[0]?.state.ingredient?.count).toBe(2)
    expect(saved.stands[0]?.state.fuel?.count).toBe(3)
    expect(Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))).bottles.every((slot) => slot === undefined)).toBe(true)
  })

  it('keeps the same position in different dimensions separate and snapshots both', () => {
    const { coordinator, service } = setup()
    const stands = makeBrewingStands()
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    Effect.runSync(service.setBottle(0, bottle).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    Effect.runSync(stands.bind('nether', at, service, coordinator))
    expect(Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))).bottles[0]).toBeUndefined()
    Effect.runSync(service.setIngredient(ingredient).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    const saved = Effect.runSync(stands.snapshot(service, coordinator))
    expect(saved.stands).toHaveLength(2)
    expect(saved.stands.find((stand) => stand.dimension === 'overworld')?.state.bottles[0]).toEqual(bottle)
    expect(saved.stands.find((stand) => stand.dimension === 'nether')?.state.ingredient).toEqual(ingredient)
    const restored = makeBrewingStands(saved)
    const next = setup()
    Effect.runSync(restored.bind('overworld', at, next.service, next.coordinator))
    expect(Effect.runSync(next.service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, next.coordinator))).bottles[0]).toEqual(bottle)
    Effect.runSync(restored.bind('nether', at, next.service, next.coordinator))
    expect(Effect.runSync(next.service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, next.coordinator))).ingredient).toEqual(ingredient)
  })

  it('assigns legacy contents once and preserves them when a switch fails', () => {
    const { coordinator, service } = setup()
    const stands = makeBrewingStands({ stands: [], unplaced: withBottle() })
    const revision = Effect.runSync(coordinator.revision)
    const failed = { ...coordinator, commit: () => Effect.fail(new WorldRevisionConflict({ expected: revision, actual: revision })) }
    expect(Exit.isFailure(Effect.runSyncExit(stands.bind('overworld', at, service, failed)))).toBe(true)
    expect(Effect.runSync(stands.snapshot(service, coordinator))).toEqual({ stands: [], unplaced: withBottle() })
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    Effect.runSync(stands.bind('overworld', other, service, coordinator))
    expect(Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))).bottles[0]).toBeUndefined()
    const saved = Effect.runSync(stands.snapshot(service, coordinator))
    expect(saved.unplaced).toBeUndefined()
    expect(saved.stands).toHaveLength(1)
    expect(saved.stands[0]?.state.bottles[0]).toEqual(bottle)
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    expect(Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))).bottles[0]).toEqual(bottle)
  })

  it('refuses to save contents awaiting settlement at a broken stand', () => {
    const { coordinator, service } = setup()
    const stands = makeBrewingStands()
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    stands.finishBreak('overworld', at)
    Effect.runSync(service.setBottle(0, bottle).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    expect(Exit.isFailure(Effect.runSyncExit(stands.snapshot(service, coordinator)))).toBe(true)
    expect(Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))).bottles[0]).toEqual(bottle)
  })

  it('advances an unbound stand to completion', () => {
    const { coordinator, service } = setup()
    const stands = makeBrewingStands()
    Effect.runSync(stands.bind('overworld', at, service, coordinator))
    Effect.runSync(service.setBottle(0, bottle).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    Effect.runSync(service.setIngredient(ingredient).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    Effect.runSync(service.setFuel(Result.getOrThrow(itemStack('blaze_powder', 1))).pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    Effect.runSync(service.addFuel.pipe(Effect.provideService(WorldCommitCoordinator, coordinator)))
    Effect.runSync(stands.bind('overworld', other, service, coordinator))
    stands.advance(20)
    const saved = Effect.runSync(stands.snapshot(service, coordinator))
    expect(saved.stands[0]?.state.bottles[0]?.item).toBe('awkward_potion')
    expect(saved.stands[0]?.state.ingredient).toBeUndefined()
  })
})
