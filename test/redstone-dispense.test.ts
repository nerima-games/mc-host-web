import { WorldIdSchema } from '@nerima-games/mc-kernel'
import {
  DEFAULT_TNT_FUSE_SECS,
  makeWorldCommitCoordinator,
  TNT_REPLICATED_OWNER_ID,
  tntOwnerRegistration,
  TntServiceSnapshotSchema,
} from '@nerima-games/mc-sim'
import { Effect, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { initialProjectileRuntimeState, launchRuntimeProjectile } from '../apps/web/projectile-runtime'
import { makeFireDispenser } from '../apps/web/redstone-dispense'

const makeHarness = async () => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: Schema.decodeUnknownSync(WorldIdSchema)('dispenser-test'),
    owners: [tntOwnerRegistration()],
  }))
  let projectiles = initialProjectileRuntimeState()
  return {
    fire: makeFireDispenser({ coordinator, launch: (arrow) => { projectiles = launchRuntimeProjectile(projectiles, arrow) } }),
    arrows: () => projectiles.projectiles,
    tnts: async () => (await Effect.runPromise(coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema))).state.tnts,
  }
}

const origin = { x: 8, y: 64, z: -3 }
const directions = {
  north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
} as const
const facings = ['north', 'south', 'west', 'east', 'up', 'down'] as const

describe('dispenser actions', () => {
  it.each(facings)('shoots an arrow %s from the face of the dispenser', async (facing) => {
    const harness = await makeHarness()
    await Effect.runPromise(harness.fire('SpawnArrow', 'overworld', origin, facing))

    const [arrow] = harness.arrows()
    const [x, y, z] = directions[facing]
    expect(arrow).toMatchObject({ dimension: 'overworld', damage: 3 })
    expect(arrow?.arrow.position).toEqual({ x: 8.5 + x * 0.75, y: 64.5 + y * 0.75, z: -2.5 + z * 0.75 })
    expect(arrow?.arrow.velocity.x).toBeCloseTo(x * 22)
    expect(arrow?.arrow.velocity.y).toBeCloseTo(y * 22)
    expect(arrow?.arrow.velocity.z).toBeCloseTo(z * 22)
    expect(await harness.tnts()).toEqual([])
  })

  it('lights each TNT in the cell ahead under its own id', async () => {
    const harness = await makeHarness()
    await Effect.runPromise(harness.fire('PrimeTnt', 'nether', origin, 'east'))
    await Effect.runPromise(harness.fire('PrimeTnt', 'overworld', origin, 'up'))

    const primed = { kind: 'primed', remainingFuseSecs: DEFAULT_TNT_FUSE_SECS }
    expect(await harness.tnts()).toEqual([
      { id: 'dispenser:tnt:1', dimension: 'nether', center: { x: 9.5, y: 64.5, z: -2.5 }, state: primed },
      { id: 'dispenser:tnt:2', dimension: 'overworld', center: { x: 8.5, y: 65.5, z: -2.5 }, state: primed },
    ])
    expect(harness.arrows()).toEqual([])
  })
})
