import { EntitySerial, isEntityId, mintEntityId, serialOfEntityId } from '@nerima-games/mc-kernel'
import { Result, Schema } from 'effect'

import { containerMetadataKey } from './item-metadata-store'

// Saves up to v23 let shields stack to 64 without a durability. Every value
// below is the stored form, so this migration does not change with the parts.

type Stored = Readonly<Record<string, unknown>>

const SHIELD = 'shield'
const NEW_SHIELD_DURABILITY = { current: 336, max: 336 } as const
const NEW_SHIELD_COMPONENTS: Stored = {
  maxStackSize: 1,
  maxDamage: NEW_SHIELD_DURABILITY.max,
  damage: 0,
  repairCost: 0,
  rarity: 'common',
}
const OLD_SHIELD_STACK_SIZE = 64
const SHULKER_BOX_CAPACITY = 27
const ROSTER_DIMENSIONS = ['overworld', 'nether', 'end'] as const

const StoredRecord = Schema.Record(Schema.String, Schema.Unknown)
const withRest = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [StoredRecord] as const)

const storedRecord = (value: unknown): Stored | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Stored : undefined

const isOldShieldCount = Schema.is(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: OLD_SHIELD_STACK_SIZE })))

const hasPossibleCount = (stack: Stored | undefined): boolean =>
  stack?.['item'] !== SHIELD || isOldShieldCount(stack['count'])

/** Whether a stack, and every stack in the shulker box it may be, holds a possible number of shields. */
const holdsPossibleShields = (stack: Stored | undefined, components: unknown): boolean => {
  const contents = storedRecord(components)?.['container']
  return hasPossibleCount(stack)
    && (!Array.isArray(contents)
      || contents.every((entry: unknown) => hasPossibleCount(storedRecord(storedRecord(entry)?.['item']))))
}

const IMPOSSIBLE_COUNT = `a stack of shields must hold 1 to ${String(OLD_SHIELD_STACK_SIZE)}`

const StoredSlot = Schema.Unknown.check(Schema.makeFilter((slot) => {
  const stack = storedRecord(slot)
  return holdsPossibleShields(stack, stack?.['components']) ? undefined : IMPOSSIBLE_COUNT
}))

const StoredEntity = Schema.Unknown.check(Schema.makeFilter((entity) => {
  const drop = storedRecord(storedRecord(entity)?.['behaviour'])
  return drop?.['_tag'] !== 'DroppedItem' || holdsPossibleShields(drop, drop['itemComponents']) ? undefined : IMPOSSIBLE_COUNT
}))

const RosterSchema = withRest({ entities: Schema.Array(StoredEntity), nextSerial: Schema.Finite })

const HeadSchema = withRest({
  state: withRest({
    dimension: Schema.Literals(ROSTER_DIMENSIONS),
    player: withRest({ feetPosition: Schema.Struct({ x: Schema.Finite, y: Schema.Finite, z: Schema.Finite }) }),
    storage: withRest({
      inventory: withRest({ slots: Schema.Array(StoredSlot) }),
      inventoryDurability: Schema.Array(Schema.Unknown),
    }),
    containerStorage: withRest({
      containers: Schema.Array(withRest({ id: Schema.String, slots: Schema.Array(StoredSlot) })),
    }),
    entities: withRest({ overworld: RosterSchema, nether: RosterSchema, end: RosterSchema }),
    workstations: Schema.optionalKey(withRest({ customNames: Schema.Record(Schema.String, Schema.String) })),
  }),
})

const singleShieldComponents = (components: unknown): unknown => {
  const recorded = storedRecord(components)
  return recorded === undefined
    ? components
    : { ...recorded, maxStackSize: 1, maxDamage: NEW_SHIELD_DURABILITY.max, damage: 0 }
}

/** The shields of one stack as stacks of one, or `undefined` for anything else. */
const singleShields = (stack: Stored): ReadonlyArray<Stored> | undefined => {
  const count = stack['count']
  if (stack['item'] !== SHIELD || !isOldShieldCount(count)) return undefined
  const single = { ...stack, count: 1, components: singleShieldComponents(stack['components']) }
  return Array.from({ length: count }, () => single)
}

type Unpacked = Readonly<{ kept: unknown; loose: ReadonlyArray<Stored> }>

/** Splits the shields inside a carried shulker box; `loose` holds those its own slots cannot take. */
const unpackShulkerBox = (components: unknown): Unpacked => {
  const recorded = storedRecord(components)
  const contents = recorded?.['container']
  if (recorded === undefined || !Array.isArray(contents)) return { kept: components, loose: [] }
  const taken = new Set(contents.map((entry: unknown) => storedRecord(entry)?.['slot']))
  const free = Array.from({ length: SHULKER_BOX_CAPACITY }, (_, slot) => slot).filter((slot) => !taken.has(slot))
  const loose: Array<Stored> = []
  const moved: Array<Stored> = []
  const kept = contents.map((entry: unknown) => {
    const held = storedRecord(entry)
    const [first, ...rest] = singleShields(storedRecord(held?.['item']) ?? {}) ?? []
    if (held === undefined || first === undefined) return entry
    for (const shield of rest) {
      const slot = free.shift()
      if (slot === undefined) loose.push(shield)
      else moved.push({ slot, item: shield })
    }
    return { ...held, item: first }
  })
  return { kept: { ...recorded, container: [...kept, ...moved] }, loose }
}

/** A stack with its shields split: what stays in its place, and the shields that need another. */
const splitStack = (stack: Stored): Readonly<{ kept: Stored; loose: ReadonlyArray<Stored> }> => {
  const [first, ...rest] = singleShields(stack) ?? []
  if (first !== undefined) return { kept: first, loose: rest }
  const box = unpackShulkerBox(stack['components'])
  return { kept: { ...stack, components: box.kept }, loose: box.loose }
}

type LooseShield = Readonly<{ stack: Stored; customName: string | undefined }>

type SplitSlots = Readonly<{
  slots: ReadonlyArray<unknown>
  /** Slots that hold a shield now, each with the name it carries. */
  shields: ReadonlyMap<number, string | undefined>
  spilled: ReadonlyArray<LooseShield>
}>

/** Splits every stack in place, then fills the empty slots in order. */
const splitSlots = (stored: ReadonlyArray<unknown>, nameOf: (slot: number) => string | undefined): SplitSlots => {
  const loose: Array<LooseShield> = []
  const shields = new Map<number, string | undefined>()
  const slots = stored.map((slot, index) => {
    const stack = storedRecord(slot)
    if (stack === undefined) return slot
    const split = splitStack(stack)
    const isShield = split.kept['item'] === SHIELD
    if (isShield) shields.set(index, nameOf(index))
    // A name on a shulker box belongs to the box, not to a shield from inside it.
    for (const shield of split.loose) loose.push({ stack: shield, customName: isShield ? nameOf(index) : undefined })
    return split.kept
  })
  for (const [index, slot] of slots.entries()) {
    if (slot !== null) continue
    const next = loose.shift()
    if (next === undefined) break
    slots[index] = next.stack
    shields.set(index, next.customName)
  }
  return { slots, shields, spilled: loose }
}

/** A drop records its components only when they differ from a new shield's. */
const isNewShield = (components: Stored): boolean =>
  Object.entries(components).every(([key, value]) => value === (NEW_SHIELD_COMPONENTS[key] ?? null))

const enchantmentsOfComponents = (components: Stored | undefined): ReadonlyArray<Stored> =>
  Object.entries(storedRecord(components?.['enchantments']) ?? {})
    .map(([id, level]) => ({ id: id.replace(/^minecraft:/, ''), level }))

const droppedShield = ({ stack, customName }: LooseShield): Stored => {
  const components = storedRecord(stack['components'])
  const componentName = components?.['customName']
  const name = customName ?? (typeof componentName === 'string' ? componentName : undefined)
  const { customName: _customName, enchantments: _enchantments, ...itemComponents } = components ?? {}
  return {
    _tag: 'DroppedItem',
    item: SHIELD,
    count: 1,
    durability: NEW_SHIELD_DURABILITY,
    ...(name === undefined ? {} : { customName: name }),
    ...(isNewShield(itemComponents) ? {} : { itemComponents }),
    enchantments: enchantmentsOfComponents(components),
    elapsedSecs: 0,
  }
}

type NewDrop = Readonly<{ feetPosition: unknown; behaviour: Stored }>

/** Splits a shield, or a shulker box holding some, that lies on the ground. */
const splitDrop = (entity: unknown): Readonly<{ kept: unknown; added: ReadonlyArray<NewDrop> }> => {
  const stored = storedRecord(entity)
  const drop = storedRecord(stored?.['behaviour'])
  if (stored === undefined || drop === undefined || drop['_tag'] !== 'DroppedItem') return { kept: entity, added: [] }
  const { itemComponents, ...plain } = drop
  const { kept, loose } = splitStack({ item: drop['item'], count: drop['count'], components: itemComponents })
  const components = kept['components'] === undefined ? {} : { itemComponents: kept['components'] }
  if (kept['item'] === SHIELD) {
    const behaviour = { ...plain, ...components, count: 1, durability: NEW_SHIELD_DURABILITY }
    return {
      kept: { ...stored, behaviour },
      added: loose.map(() => ({ feetPosition: stored['feetPosition'], behaviour })),
    }
  }
  return {
    kept: { ...stored, behaviour: { ...plain, ...components } },
    added: loose.map((stack) => ({
      feetPosition: stored['feetPosition'],
      behaviour: droppedShield({ stack, customName: undefined }),
    })),
  }
}

export const migrateStackedShields = (payload: unknown): Result.Result<unknown, Schema.SchemaError> =>
  Result.map(Schema.decodeUnknownResult(HeadSchema)(payload), (head) => {
    const { state } = head
    const customNames = new Map(Object.entries(state.workstations?.customNames ?? {}))
    const keepNames = (split: SplitSlots, keyOf: (slot: number) => string): void => {
      for (const [slot, name] of split.shields) {
        if (name === undefined) customNames.delete(keyOf(slot))
        else customNames.set(keyOf(slot), name)
      }
    }

    const inventory = splitSlots(state.storage.inventory.slots, (slot) => customNames.get(String(slot)))
    keepNames(inventory, String)

    const spilled = [...inventory.spilled]
    const containers = state.containerStorage.containers.map((container) => {
      const keyOf = (slot: number): string => containerMetadataKey(container.id, slot)
      const split = splitSlots(container.slots, (slot) => customNames.get(keyOf(slot)))
      keepNames(split, keyOf)
      spilled.push(...split.spilled)
      return {
        ...container,
        slots: split.slots.map((slot, index) =>
          split.shields.has(index) ? { ...storedRecord(slot), durability: NEW_SHIELD_DURABILITY } : slot),
      }
    })

    const grounds = ROSTER_DIMENSIONS.map((dimension) => {
      const drops = state.entities[dimension].entities.map(splitDrop)
      return {
        dimension,
        kept: drops.map(({ kept }) => kept),
        added: [
          ...drops.flatMap(({ added }) => added),
          ...(dimension === state.dimension
            ? spilled.map((shield): NewDrop => ({ feetPosition: state.player.feetPosition, behaviour: droppedShield(shield) }))
            : []),
        ],
      }
    })
    // One counter serves all three rosters, so a new id is past every one of them.
    let nextSerial = grounds.reduce((highest, { dimension, kept }) => kept.reduce<number>((serial, entity) => {
      const id = storedRecord(entity)?.['id']
      const used = isEntityId(id) ? serialOfEntityId(id) : undefined
      return used === undefined ? serial : Math.max(serial, used + 1)
    }, Math.max(highest, state.entities[dimension].nextSerial)), 0)
    const rosters = grounds.map(({ dimension, kept, added }) => {
      const entities = [...kept, ...added.map(({ feetPosition, behaviour }) => {
        const id = mintEntityId(EntitySerial(nextSerial))
        nextSerial += 1
        return { id, kind: 'dropped_item', feetPosition, healthPoints: 1, behaviour }
      })]
      return [dimension, { ...state.entities[dimension], entities, ...(added.length === 0 ? {} : { nextSerial }) }] as const
    })

    return {
      ...head,
      state: {
        ...state,
        storage: {
          ...state.storage,
          inventory: { ...state.storage.inventory, slots: inventory.slots },
          inventoryDurability: state.storage.inventoryDurability.map((durability, slot) =>
            inventory.shields.has(slot) ? NEW_SHIELD_DURABILITY : durability),
        },
        containerStorage: { ...state.containerStorage, containers },
        entities: { ...state.entities, ...Object.fromEntries(rosters) },
        ...(state.workstations === undefined ? {} : { workstations: { ...state.workstations, customNames: Object.fromEntries(customNames) } }),
      },
    }
  })
