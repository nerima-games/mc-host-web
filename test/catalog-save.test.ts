import { describe, expect, it } from 'vitest'

import { savedWorld } from '../e2e/catalog/exec/read-save'
import { DEFAULT_PLAYER_SETTINGS, PLAYER_SETTINGS_KEY } from '../apps/web/settings'
import { buildFixtureFiles, type FixtureFile, type FixtureId } from './fixtures/build'
import { CATALOG_SESSION_ID, catalogRecords, type Scene } from './fixtures/catalog-save'

const files = buildFixtureFiles()
const fixture = (id: FixtureId): FixtureFile => JSON.parse(files[`${id}.json`]!) as FixtureFile
const read = (id: FixtureId, scene: Scene) =>
  savedWorld(catalogRecords(fixture(id), scene).records, CATALOG_SESSION_ID)

describe('catalog save', () => {
  it('keeps every value a scene passes', () => {
    const feetPosition = { x: 3.5, y: 80, z: 4.5 }
    const records = catalogRecords(fixture('F01'), {
      state: { player: { feetPosition, yawRadians: 1, pitchRadians: -0.5 } },
      slots: [{ item: 'stone', count: 7 }],
      settings: { showFps: !DEFAULT_PLAYER_SETTINGS.showFps },
    }).records

    const world = savedWorld(records, CATALOG_SESSION_ID)

    expect(world.state.player).toEqual({ feetPosition, yawRadians: 1, pitchRadians: -0.5 })
    expect(world.state.storage.inventory.slots[0]).toMatchObject({ item: 'stone', count: 7 })
    expect(records.find((record) => record.key === PLAYER_SETTINGS_KEY)?.envelope).toBeDefined()
  })

  it('shows one edited block and its orientation, over generated terrain', () => {
    const at = { x: -3, y: 100, z: 20 }
    const world = read('F01', {
      blocks: [{ dimension: 'overworld', at, block: 'furnace', state: { facing: 'east', lit: false } }],
    })

    expect(world.blockAt('overworld', at)).toEqual({ block: 'furnace', state: { facing: 'east', lit: false } })
    expect(world.blockAt('overworld', { ...at, y: 101 })).toMatchObject({ block: 'air' })
    expect(world.blockAt('overworld', { x: 500, y: 100, z: 500 })).toBe('not-saved')
    expect(world.blockAt('nether', at)).toBe('not-saved')
  })

  it('keeps the chunks the fixture already holds', () => {
    const before = savedWorld(fixture('F03').records, fixture('F03').sessionId)
    const { x, y, z } = before.state.player.feetPosition
    const at = { x: Math.floor(x), y: Math.floor(y) - 1, z: Math.floor(z) }

    expect(read('F03', {}).blockAt('overworld', at)).toEqual(before.blockAt('overworld', at))
    expect(before.blockAt('overworld', at)).not.toBe('not-saved')
  })
})
