import { describe, expect, it } from '@effect/vitest'
import { InMemoryStorageLayer } from '@nerima-games/mc-save'
import { EnchantmentLevel, type ItemType } from '@nerima-games/mc-kernel'
import { durabilityForItem, equipmentItem, INVENTORY_SLOT_COUNT, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { encodeEnchantedItem, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result } from 'effect'

import { withLegacyEnchantedItems } from '../apps/web/legacy-enchanted-items'
import { loadSession, saveSession, type SessionState } from '../apps/web/session-persistence'
import { sessionState } from './fixtures/session-state'

const CHEST = 'overworld:4,65,-2'
const stackOf = (item: ItemType) => Result.getOrThrow(itemStack(item, 1))

const entry = (item: ItemType, id: EnchantmentId, level: number): string => {
  const encoded = encodeEnchantedItem({
    item,
    durability: durabilityForItem(item),
    enchantments: [{ id, level: EnchantmentLevel(level) }],
  })
  if (!encoded.ok) throw new Error(`invalid fixture: ${JSON.stringify(encoded.issues)}`)
  return encoded.encoded
}

/** A save from before enchantments were part of a stack: one item in each kind of slot. */
const savedWith = (enchantedItems: Readonly<Record<string, string>>): SessionState => {
  const state = sessionState(42)
  const storage = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, slot) => slot === 3 ? stackOf('diamond_sword') : undefined),
  })
  return {
    ...state,
    storage: {
      ...storage,
      equipment: {
        slots: {
          ...storage.equipment.slots,
          chest: Result.getOrThrow(equipmentItem(stackOf('iron_chestplate'), { current: 200, max: 240 })),
        },
      },
    },
    containerStorage: {
      version: 3,
      containers: [{
        id: CHEST,
        kind: 'chest',
        slots: Array.from({ length: 27 }, (_, slot) =>
          slot === 7 ? { ...stackOf('bow'), durability: { current: 300, max: 384 } } : null),
      }],
    },
    workstations: { enchantmentSeed: 7, customNames: { 3: 'Keeper' }, enchantedItems, respawn: null },
  }
}

const enchantmentsIn = ({ storage, containerStorage }: SessionState) => ({
  inventory: storage.inventory.slots[3]?.components.enchantments,
  equipment: storage.equipment.slots.chest?.components.enchantments,
  container: containerStorage.containers[0]?.slots[7]?.components.enchantments,
})

const SAVED = {
  3: entry('diamond_sword', 'sharpness', 5),
  'equipment:chest': entry('iron_chestplate', 'protection', 4),
  [`container:${CHEST}:7`]: entry('bow', 'power', 2),
}
const MOVED = {
  inventory: { 'minecraft:sharpness': 5 },
  equipment: { 'minecraft:protection': 4 },
  container: { 'minecraft:power': 2 },
}

describe('enchantments of an older save', () => {
  it('move onto the inventory, equipment and container stacks they name', () => {
    const migrated = withLegacyEnchantedItems(savedWith(SAVED))

    expect(enchantmentsIn(migrated)).toEqual(MOVED)
    expect(migrated.workstations).toEqual({
      enchantmentSeed: 7, customNames: { 3: 'Keeper' }, enchantedItems: {}, respawn: null,
    })
    expect(migrated.storage.equipment.slots.chest?.durability).toEqual({ current: 200, max: 240 })
    expect(migrated.containerStorage.containers[0]?.slots[7]?.durability).toEqual({ current: 300, max: 384 })
  })

  it.effect('are the same after the world is saved and opened again', () => Effect.gen(function* () {
    const reopen = (state: SessionState, revision: string) => Effect.gen(function* () {
      yield* saveSession({
        sessionId: 'legacy-enchantments',
        revision,
        metadata: { name: 'Legacy', mode: 'survival', difficulty: 'normal' },
        state,
        chunks: [],
      })
      return withLegacyEnchantedItems(Option.getOrThrow(yield* loadSession('legacy-enchantments')).state)
    })

    const first = yield* reopen(savedWith(SAVED), 'r1')
    const second = yield* reopen(first, 'r2')

    expect(enchantmentsIn(first)).toEqual(MOVED)
    expect(second).toEqual(first)
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it('stay off a stack that is not the item they were saved for', () => {
    const migrated = withLegacyEnchantedItems(savedWith({
      3: entry('diamond_pickaxe', 'efficiency', 2),
      'equipment:chest': '{',
      [`container:${CHEST}:8`]: entry('bow', 'power', 2),
    }))

    expect(enchantmentsIn(migrated)).toEqual({ inventory: undefined, equipment: undefined, container: undefined })
    expect(migrated.workstations?.enchantedItems).toEqual({})
  })

  it('leave a state without any as it is', () => {
    const state = savedWith({})
    expect(withLegacyEnchantedItems(state)).toBe(state)
  })
})
