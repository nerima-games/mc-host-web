import { StoragePort } from '@nerima-games/mc-save'
import { BlockId, ChunkAxis, blockTypeOfId, chunkCoord } from '@nerima-games/mc-kernel'
import { NoiseSeed, blockIndex } from '@nerima-games/mc-worldgen'
import { emptyInventorySnapshot, inventoryViewModel } from '@nerima-games/mx-ui'
import { Effect, Option, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { loadSession, saveSession, sessionHeadKey } from '../apps/web/session-persistence'
import { makeSessionTerrainSources } from '../apps/web/session-restoration'
import { DEFAULT_PLAYER_SETTINGS, loadPlayerSettings } from '../apps/web/settings'
import { withLegacyEnchantedItems } from '../apps/web/legacy-enchanted-items'
import { enchantmentsOf } from '../apps/web/enchanted-item-state'
import { buildFixtureFiles, type FixtureFile, type FixtureId } from './fixtures/build'
import {
  CATALOG_SESSION_ID,
  catalogRecords,
  memoryStorage,
  savedWorld,
  type CatalogRecord,
  type Scene,
} from './fixtures/catalog-save'

const files = buildFixtureFiles()
const fixture = (id: FixtureId): FixtureFile => JSON.parse(files[`${id}.json`]!) as FixtureFile
const read = (id: FixtureId, scene: Scene) =>
  savedWorld(catalogRecords(fixture(id), scene).records, CATALOG_SESSION_ID)

const storageOf = (records: ReadonlyArray<CatalogRecord>) =>
  memoryStorage(new Map(records.map((record) => [record.key, record.envelope])))

describe('catalog save', () => {
  it('restores the enchantment on a catalog sword into its stack', () => {
    const { state } = read('F01', { slots: [{ item: 'iron_sword', enchantments: { sharpness: 5 } }] })
    const restored = withLegacyEnchantedItems(state)
    const sword = restored.storage.inventory.slots[0]
    expect(sword?.item).toBe('iron_sword')
    expect(sword === undefined ? [] : enchantmentsOf(sword)).toMatchObject([{ id: 'sharpness', level: 5 }])
  })

  it('projects a restored catalog sword enchantment into the inventory tooltip model', () => {
    const { state } = read('F01', { slots: [{ item: 'iron_sword', enchantments: { sharpness: 5 } }] })
    const restored = withLegacyEnchantedItems(state)
    const model = inventoryViewModel({ ...emptyInventorySnapshot, inventory: restored.storage.inventory })
    const hotbar = model.regions.find((region) => region.id === 'hotbar')
    expect(hotbar?.kind).toBe('slots')
    if (hotbar?.kind !== 'slots') throw new Error('missing hotbar')
    expect(hotbar.slots[0]?.enchantments).toMatchObject([{ id: 'sharpness', level: 5 }])
  })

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
    const settings = Effect.runSync(loadPlayerSettings().pipe(Effect.provideService(StoragePort, storageOf(records))))
    expect(settings).toEqual({ ...DEFAULT_PLAYER_SETTINGS, showFps: !DEFAULT_PLAYER_SETTINGS.showFps })
  })

  it('puts enchanted armour on the player', () => {
    const { state } = read('F01', { slots: [], equipment: { chest: { item: 'iron_chestplate', enchantments: { protection: 4 } } } })

    expect(state.storage.equipment.slots.chest).toMatchObject({ item: 'iron_chestplate', count: 1 })
    expect(state.storage.equipment.slots.head).toBeNull()
    expect(JSON.parse(state.workstations!.enchantedItems['equipment:chest']!)).toMatchObject({
      item: 'iron_chestplate',
      enchantments: [{ id: 'protection', level: 4 }],
    })
    expect(() => read('F01', { equipment: {} })).toThrow('equipment needs slots')
  })

  it('writes the game mode and difficulty of a scene over the fixture', () => {
    const metadataOf = (scene: Scene) => Option.getOrThrow(Effect.runSync(
      loadSession(CATALOG_SESSION_ID).pipe(Effect.provideService(StoragePort, storageOf(catalogRecords(fixture('F01'), scene).records))),
    )).metadata

    const kept = metadataOf({})
    expect(kept).toMatchObject({ mode: 'survival', difficulty: 'normal' })
    expect(metadataOf({ mode: 'creative' })).toEqual({ ...kept, mode: 'creative' })
    expect(metadataOf({ difficulty: 'hard' })).toEqual({ ...kept, difficulty: 'hard' })
  })

  it('refuses a save whose live revision only opens from the checkpoint', () => {
    const { records } = catalogRecords(fixture('F01'), {})
    const storage = storageOf(records)
    const { metadata, state } = Option.getOrThrow(
      Effect.runSync(loadSession(CATALOG_SESSION_ID).pipe(Effect.provideService(StoragePort, storage))),
    )
    // The second save turns the first revision into the checkpoint.
    Effect.runSync(saveSession({ sessionId: CATALOG_SESSION_ID, revision: 'catalog-r2', metadata, state, chunks: [] })
      .pipe(Effect.provideService(StoragePort, storage)))
    const keys = Effect.runSync(storage.keys)
    const stored = keys.map((key) => ({ key, envelope: Option.getOrThrow(Effect.runSync(storage.get(key))) }))
    const broken = stored.map((record) => record.key === sessionHeadKey(CATALOG_SESSION_ID)
      ? { ...record, envelope: { ...record.envelope, payload: null } }
      : record)

    expect(savedWorld(stored, CATALOG_SESSION_ID).revision).toBe('catalog-r2')
    expect(() => savedWorld(broken, CATALOG_SESSION_ID)).toThrow('only the checkpoint opens')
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

  it('preserves explicit collision fixture orientations through save and load', () => {
    const ladder = { x: 8, y: 100, z: 8 }
    const cluster = { x: 9, y: 100, z: 8 }
    const world = read('F01', { blocks: [
      { dimension: 'overworld', at: ladder, block: 'ladder', state: { facing: 'north' } },
      { dimension: 'overworld', at: cluster, block: 'amethyst_cluster', state: { facing: 'up', waterlogged: false } },
    ] })

    expect(world.blockAt('overworld', ladder)).toMatchObject({ block: 'ladder', state: { facing: 'north' } })
    expect(world.blockAt('overworld', cluster)).toMatchObject({ block: 'amethyst_cluster', state: { facing: 'up', waterlogged: false } })
  })

  it('fills an edited Nether chunk with the Nether terrain', () => {
    const world = read('F01', { blocks: [{ dimension: 'nether', at: { x: 0, y: 40, z: 0 }, block: 'stone' }] })
    const sources = makeSessionTerrainSources(NoiseSeed(world.state.seed))
    const coord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
    const generatedId = (dimension: 'nether' | 'overworld'): number =>
      Effect.runSync(sources[dimension](coord)).blocks[blockIndex(1, 40, 1)]!
    // The terrains differ at this block, so the check fails if the overworld generator fills the Nether.
    expect(generatedId('nether')).not.toBe(generatedId('overworld'))

    const expected = Result.getOrThrow(blockTypeOfId(BlockId(generatedId('nether'))))
    expect(world.blockAt('nether', { x: 1, y: 40, z: 1 })).toMatchObject({ block: expected })
  })

  it('refuses a block coordinate that is not a whole number', () => {
    expect(() => read('F01', { blocks: [{ dimension: 'overworld', at: { x: 1.5, y: 100, z: 20 }, block: 'stone' }] }))
      .toThrow('x 1.5 is not a whole block coordinate')
  })

  it('keeps the chunks the fixture already holds', () => {
    const before = savedWorld(fixture('F03').records, fixture('F03').sessionId)
    const { x, y, z } = before.state.player.feetPosition
    const at = { x: Math.floor(x), y: Math.floor(y) - 1, z: Math.floor(z) }

    expect(read('F03', {}).blockAt('overworld', at)).toEqual(before.blockAt('overworld', at))
    expect(before.blockAt('overworld', at)).not.toBe('not-saved')
  })
})
