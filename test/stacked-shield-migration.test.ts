import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'

import { migrateStackedShields } from '../apps/web/stacked-shield-migration'

const FULL = { current: 336, max: 336 }
const CHEST = 'overworld:4,65,-2'
const FEET = { x: 1.5, y: 64, z: -2.5 }

const stone = { item: 'stone', count: 12, components: null }
const shield = (count: number, components: unknown = null) => ({ item: 'shield', count, components })
const OLD_COMPONENTS = { maxStackSize: 64, maxDamage: null, damage: null, enchantments: { 'minecraft:unbreaking': 2 } }
const NEW_COMPONENTS = { ...OLD_COMPONENTS, maxStackSize: 1, maxDamage: 336, damage: 0 }

const slotsOf = (length: number, fill: unknown, held: Readonly<Record<number, unknown>>) =>
  Array.from({ length }, (_, slot) => slot in held ? held[slot] : fill)

type Saved = Readonly<{
  inventory?: Readonly<Record<number, unknown>>
  inventoryFill?: unknown
  chest?: Readonly<Record<number, unknown>>
  chestFill?: unknown
  drops?: ReadonlyArray<unknown>
  customNames?: Readonly<Record<string, string>>
}>

const saved = ({ inventory = {}, inventoryFill = null, chest = {}, chestFill = null, drops = [], customNames }: Saved) => ({
  sessionId: 's',
  state: {
    seed: 1,
    dimension: 'overworld',
    player: { feetPosition: FEET, yawRadians: 0 },
    storage: {
      inventory: { slots: slotsOf(36, inventoryFill, inventory) },
      equipment: { slots: { offhand: null } },
      inventoryDurability: Array.from({ length: 36 }, () => null),
    },
    containerStorage: { version: 3, containers: [{ id: CHEST, kind: 'chest', slots: slotsOf(27, chestFill, chest) }] },
    entities: {
      overworld: { entities: [], nextSerial: 4 },
      nether: { entities: drops, nextSerial: 9 },
      end: { entities: [], nextSerial: 0 },
    },
    ...(customNames === undefined ? {} : { workstations: { enchantmentSeed: 7, customNames } }),
  },
})

type Migrated = ReturnType<typeof saved> & {
  readonly state: { readonly workstations?: { readonly customNames: Readonly<Record<string, string>> } }
}
const migrated = (options: Saved): Migrated['state'] =>
  (Result.getOrThrow(migrateStackedShields(saved(options))) as Migrated).state

const box = (contents: ReadonlyArray<Readonly<{ slot: number; item: unknown }>>) =>
  ({ item: 'shulker_box', count: 1, components: { container: contents } })
const fullBox = (first: unknown) =>
  box(Array.from({ length: 27 }, (_, slot) => ({ slot, item: slot === 0 ? first : stone })))

const dropped = (stack: object) =>
  ({ id: 'e:7', kind: 'dropped_item', feetPosition: FEET, healthPoints: 1, behaviour: { _tag: 'DroppedItem', enchantments: [], elapsedSecs: 0, ...stack } })

describe('migrateStackedShields', () => {
  it('spreads a carried stack over the empty slots, each at full durability', () => {
    const { storage, entities } = migrated({ inventory: { 0: stone, 1: shield(3), 2: stone } })

    expect(storage.inventory.slots.slice(0, 6)).toEqual([stone, shield(1), stone, shield(1), shield(1), null])
    expect(storage.inventoryDurability.slice(0, 6)).toEqual([null, FULL, null, FULL, FULL, null])
    expect(entities.overworld).toEqual({ entities: [], nextSerial: 4 })
  })

  it('gives recorded components the limits of a new shield and keeps the rest', () => {
    const { storage } = migrated({ inventory: { 0: shield(2, OLD_COMPONENTS) } })

    expect(storage.inventory.slots.slice(0, 2)).toEqual([shield(1, NEW_COMPONENTS), shield(1, NEW_COMPONENTS)])
  })

  it('drops at the feet what neither the inventory nor the chest can take', () => {
    const rare = { ...OLD_COMPONENTS, rarity: 'rare' }
    const newRare = { ...NEW_COMPONENTS, rarity: 'rare' }
    const plain = { maxStackSize: 64, maxDamage: null, damage: null, repairCost: 0, rarity: 'common', enchantments: null }
    const { storage, containerStorage, entities } = migrated({
      inventory: { 0: shield(3, rare), 1: null },
      inventoryFill: stone,
      chest: { 26: shield(2, plain) },
      chestFill: stone,
      customNames: { [`container:${CHEST}:26`]: 'Gate' },
    })

    expect(storage.inventory.slots.slice(0, 3)).toEqual([shield(1, newRare), shield(1, newRare), stone])
    expect(containerStorage.containers[0]?.slots[26]).toEqual({
      ...shield(1, { ...plain, maxStackSize: 1, maxDamage: 336, damage: 0 }),
      durability: FULL,
    })
    const { enchantments: _enchantments, ...itemComponents } = newRare
    const drop = { _tag: 'DroppedItem', item: 'shield', count: 1, durability: FULL, elapsedSecs: 0 }
    expect(entities.overworld).toEqual({
      entities: [
        { id: 'e:9', kind: 'dropped_item', feetPosition: FEET, healthPoints: 1, behaviour: { ...drop, itemComponents, enchantments: [{ id: 'unbreaking', level: 2 }] } },
        { id: 'e:10', kind: 'dropped_item', feetPosition: FEET, healthPoints: 1, behaviour: { ...drop, customName: 'Gate', enchantments: [] } },
      ],
      nextSerial: 11,
    })
    expect(entities.nether.nextSerial).toBe(9)
  })

  it('names every shield of a named stack and clears a stale name from a slot it fills', () => {
    const { workstations } = migrated({
      inventory: { 0: shield(2), 2: shield(2) },
      chest: { 0: shield(2) },
      customNames: { 0: 'Old Guard', 3: 'Stale', 9: 'Kept', [`container:${CHEST}:0`]: 'Gate' },
    })

    expect(workstations?.customNames).toEqual({
      0: 'Old Guard', 1: 'Old Guard', 9: 'Kept', [`container:${CHEST}:0`]: 'Gate', [`container:${CHEST}:1`]: 'Gate',
    })
  })

  it('splits shields inside a shulker box, and takes out those that do not fit', () => {
    const roomy = box([{ slot: 0, item: shield(3) }, { slot: 1, item: stone }])
    const { storage } = migrated({ inventory: { 0: roomy, 1: fullBox(shield(2)) }, customNames: { 1: 'My Box' } })

    expect(storage.inventory.slots[0]).toEqual(box([
      { slot: 0, item: shield(1) }, { slot: 1, item: stone }, { slot: 2, item: shield(1) }, { slot: 3, item: shield(1) },
    ]))
    expect(storage.inventory.slots[1]).toEqual(fullBox(shield(1)))
    expect(storage.inventory.slots.slice(2, 4)).toEqual([shield(1), null])
  })

  it('splits a stack on the ground where it lies, with its name and age', () => {
    const lying = (id: string, behaviour: object) =>
      ({ id, kind: 'dropped_item', feetPosition: { x: 0.5, y: 70, z: 0.5 }, healthPoints: 1, behaviour })
    const field = { _tag: 'DroppedItem', item: 'shield', count: 2, durability: null, customName: 'Field', enchantments: [], elapsedSecs: 12.5 }
    const shulker = {
      _tag: 'DroppedItem', item: 'shulker_box', count: 1, durability: null, enchantments: [], elapsedSecs: 1,
      itemComponents: fullBox(shield(2)).components,
    }
    const { entities } = migrated({ drops: [lying('e:7', field), lying('e:8', shulker)] })

    const one = { ...field, count: 1, durability: FULL }
    expect(entities.nether).toEqual({
      entities: [
        lying('e:7', one),
        lying('e:8', { ...shulker, itemComponents: fullBox(shield(1)).components }),
        lying('e:9', one),
        lying('e:10', { _tag: 'DroppedItem', item: 'shield', count: 1, durability: FULL, enchantments: [], elapsedSecs: 0 }),
      ],
      nextSerial: 11,
    })
  })

  it.each([['null', { durability: null }], ['missing', {}]])('gives a single dropped shield its durability when that is %s', (_name, stored) => {
    const drop = (behaviour: object) =>
      ({ id: 'e:7', kind: 'dropped_item', feetPosition: FEET, healthPoints: 1, behaviour })
    const lone = { _tag: 'DroppedItem', item: 'shield', count: 1, enchantments: [], elapsedSecs: 3 }

    const { entities } = migrated({ drops: [drop({ ...lone, ...stored })] })

    expect(entities.nether).toEqual({ entities: [drop({ ...lone, durability: FULL })], nextSerial: 9 })
  })

  it('leaves a save without shields as it was', () => {
    const payload = saved({ inventory: { 0: stone, 4: box([{ slot: 0, item: stone }]) }, chest: { 3: stone }, customNames: { 0: 'Rock' } })

    expect(Result.getOrThrow(migrateStackedShields(payload))).toEqual(payload)
  })

  describe.each<[string, (stack: object) => Saved]>([
    ['the inventory', (stack) => ({ inventory: { 3: stack } })],
    ['a chest', (stack) => ({ chest: { 3: stack } })],
    ['a carried shulker box', (stack) => ({ inventory: { 3: box([{ slot: 5, item: stack }]) } })],
    ['a shulker box in a chest', (stack) => ({ chest: { 3: box([{ slot: 5, item: stack }]) } })],
    ['the ground', (stack) => ({ drops: [dropped(stack)] })],
    ['a shulker box on the ground', (stack) => ({
      drops: [dropped({ item: 'shulker_box', count: 1, itemComponents: box([{ slot: 5, item: stack }]).components })],
    })],
  ])('shields in %s', (_place, holding) => {
    it.each([1, 64])('are split when there are %d', (count) => {
      expect(Result.isSuccess(migrateStackedShields(saved(holding({ item: 'shield', count }))))).toBe(true)
    })

    it.each([
      ['65', { count: 65 }],
      ['2 ** 32', { count: 2 ** 32 }],
      ['0', { count: 0 }],
      ['-1', { count: -1 }],
      ['1.5', { count: 1.5 }],
      ['NaN', { count: Number.NaN }],
      ['a string', { count: '2' }],
      ['null', { count: null }],
      ['missing', {}],
    ])('fail the migration when their count is %s', (_name, stored) => {
      expect(Result.isFailure(migrateStackedShields(saved(holding({ item: 'shield', ...stored }))))).toBe(true)
    })
  })

  it('fails on a head that is not a session', () => {
    expect(Result.isFailure(migrateStackedShields({ state: { storage: {} } }))).toBe(true)
  })
})
