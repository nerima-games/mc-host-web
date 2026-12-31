import { expect, type Locator, type Page } from '@playwright/test'
import {
  ITEM_TYPES,
  PositionAxis,
  blockIdOf,
  blockPositionOfPosition,
  maxStackCountForItem,
  position,
  type BlockType,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'

import { centreOf } from '../../drivers/exec/screen.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave } from './sky-scene'

/**
 * Catalog case t3/X-04: every item, moved into each of nine containers in six ways.
 * An item the container takes must arrive, any other must stay out of it, and
 * neither may change how many of the item there are, counting the player and the ground. What a container takes, and what
 * each gesture does, are vanilla's rules and not this game's.
 */

const GESTURES = ['left click', 'right click', 'shift click', 'drag', 'number key', 'drop'] as const
type Gesture = (typeof GESTURES)[number]

type Stack = { readonly item: string; readonly count?: number } | null | undefined
type Snapshot = {
  /** Only a tick moves this clock. */
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<Stack>; readonly equipment: Readonly<Record<string, Stack>> }
  readonly containerStorage: { readonly containers: ReadonlyArray<{ readonly slots: ReadonlyArray<Stack> }> }
  readonly chestUi: { readonly selectedSlot: unknown }
  readonly brewing: { readonly bottles: ReadonlyArray<Stack>; readonly ingredient?: Stack; readonly fuel?: Stack; readonly fuelCharges: number }
  /** Every entity of the world; one that lies on the ground as an item names it. */
  readonly entities: ReadonlyArray<{ readonly item?: string; readonly count?: number }>
}

type Container = {
  readonly name: string
  /** The block that opens the screen; the player's own screen when absent. */
  readonly block?: BlockType
  /** Every slot of the container on screen. */
  readonly slots: string
  /** The slot an item is put into, for the item at this place in the batch. */
  readonly target: (item: ItemType, place: number) => string
  /** What the container holds, when the game's snapshot tells it; otherwise the counts on its screen do. */
  readonly stacks?: (snapshot: Snapshot) => ReadonlyArray<Stack>
  readonly takes: (item: ItemType, gesture: Gesture) => boolean
  /** The game puts in the item in hand, so it is selected before a left click. */
  readonly byHand?: true
  /** Items do not share a target, so the next item can follow without a new world. */
  readonly roomy?: true
}

/**
 * What Java Edition 26.4.1 smelts, burns and brews, under this game's names and among the items it has:
 * the smelting recipes (https://github.com/misode/mcmeta/tree/data/data/minecraft/recipe), the items with the
 * `cooking_fuel` component (https://raw.githubusercontent.com/misode/mcmeta/summary/item_components/data.json), the
 * brewing recipes under `recipe/brewing` and the tag `brewing_potion_inputs`.
 */
const SMELTED: ReadonlySet<ItemType> = new Set<ItemType>([
  'beef', 'cactus', 'chicken', 'chorus_fruit', 'coal_ore', 'cobblestone', 'cod', 'copper_ore', 'deepslate_coal_ore',
  'deepslate_copper_ore', 'deepslate_diamond_ore', 'deepslate_emerald_ore', 'deepslate_gold_ore',
  'deepslate_iron_ore', 'deepslate_lapis_ore', 'deepslate_redstone_ore', 'diamond_ore', 'emerald_ore', 'gold_axe',
  'gold_boots', 'gold_chestplate', 'gold_helmet', 'gold_hoe', 'gold_leggings', 'gold_ore', 'gold_pickaxe',
  'gold_shovel', 'gold_sword', 'iron_axe', 'iron_boots', 'iron_chestplate', 'iron_helmet', 'iron_hoe',
  'iron_leggings', 'iron_ore', 'iron_pickaxe', 'iron_shovel', 'iron_sword', 'kelp', 'lapis_ore', 'mutton',
  'netherrack', 'oak_leaves', 'oak_log', 'porkchop', 'potato', 'rabbit', 'raw_copper', 'raw_gold', 'raw_iron',
  'redstone_ore', 'salmon', 'sand', 'sandstone', 'stone',
])
const FUELS: ReadonlySet<ItemType> = new Set<ItemType>([
  'black_banner', 'blaze_rod', 'blue_banner', 'bookshelf', 'bow', 'bowl', 'brown_banner', 'charcoal', 'chest',
  'coal', 'coal_block', 'crafting_table', 'cyan_banner', 'door', 'fishing_rod', 'gray_banner', 'green_banner',
  'ladder', 'lava_bucket', 'light_blue_banner', 'light_gray_banner', 'lime_banner', 'magenta_banner', 'oak_boat',
  'oak_log', 'oak_planks', 'oak_stairs', 'orange_banner', 'pink_banner', 'purple_banner', 'red_banner', 'sapling',
  'stick', 'white_banner', 'wooden_axe', 'wooden_hoe', 'wooden_pickaxe', 'wooden_shovel', 'wooden_sword', 'wool',
  'yellow_banner',
])
const BREWING_INGREDIENTS: ReadonlySet<ItemType> = new Set<ItemType>([
  'blaze_powder', 'dragon_breath', 'ghast_tear', 'glistering_melon_slice', 'glowstone_dust', 'golden_carrot',
  'gunpowder', 'nether_wart', 'pufferfish', 'redstone_dust', 'spider_eye', 'stone', 'sugar',
])
const BOTTLES: ReadonlySet<ItemType> = new Set<ItemType>([
  'awkward_potion', 'glass_bottle', 'potion_of_healing', 'potion_of_healing_ii', 'potion_of_poison',
  'potion_of_regeneration', 'potion_of_swiftness', 'potion_of_swiftness_ii', 'potion_of_swiftness_long',
  'water_bottle',
])
const ARMOUR: ReadonlyArray<RegExp> = [
  /_helmet$|^carved_pumpkin$|_head$|_skull$/, /_chestplate$|^elytra$/, /_leggings$/, /_boots$/,
]
const EQUIPMENT = ['head', 'chest', 'legs', 'feet'] as const
/** A shift click in the player's own screen puts these on: https://minecraft.wiki/w/Controls. */
const isWorn = (item: ItemType): boolean => item === 'shield' || ARMOUR.some((worn) => worn.test(item))

const region = (name: string, index: number): string => `[data-region="${name}"] [data-slot-index="${String(index)}"]`
const everything = (): boolean => true

const CONTAINERS: ReadonlyArray<Container> = [
  {
    name: 'hotbar', roomy: true, takes: (item, gesture) => gesture !== 'shift click' || !isWorn(item), slots: '[data-region="hotbar"] [data-slot-index]',
    target: (_, place) => region('hotbar', place), stacks: ({ inventory }) => inventory.slots.slice(0, 9),
  },
  {
    name: 'inventory', roomy: true, takes: (item, gesture) => gesture !== 'shift click' || !isWorn(item), slots: '[data-region="main"] [data-slot-index]',
    target: (_, place) => region('main', place), stacks: ({ inventory }) => inventory.slots.slice(9),
  },
  {
    name: 'armour', takes: (item) => ARMOUR.some((worn) => worn.test(item)), slots: '[data-region="armour"] [data-slot-index]',
    target: (item) => region('armour', Math.max(0, ARMOUR.findIndex((worn) => worn.test(item)))),
    stacks: ({ inventory }) => EQUIPMENT.map((slot) => inventory.equipment[slot]),
  },
  {
    // A shift click sends only a shield to the off hand; the other gestures put any item there.
    name: 'off hand', takes: (item, gesture) => gesture !== 'shift click' || item === 'shield',
    slots: '[data-region="offhand"] [data-slot-index]', target: () => region('offhand', 0),
    stacks: ({ inventory }) => [inventory.equipment['offhand']],
  },
  {
    name: 'chest', block: 'chest', roomy: true, takes: everything, slots: '[data-interaction-region="chest"]',
    target: (_, place) => `[data-interaction-region="chest"][data-interaction-slot="${String(place)}"]`,
    stacks: ({ containerStorage }) => containerStorage.containers.flatMap(({ slots }) => slots),
  },
  {
    // Only what the furnace can use: by hand vanilla also lets the input slot hold items that never cook.
    // The fuel slot takes an empty bucket as well: https://minecraft.wiki/w/Furnace.
    name: 'furnace', block: 'furnace', byHand: true,
    takes: (item, gesture) => SMELTED.has(item) || FUELS.has(item) || (item === 'bucket' && gesture !== 'shift click'),
    slots: '[data-furnace-slot]', target: (item) => `[data-furnace-slot="${SMELTED.has(item) ? 'input' : 'fuel'}"]`,
  },
  {
    // On screen: the fuel, the ingredient and three bottles.
    name: 'brewing stand', block: 'brewing_stand', byHand: true, takes: (item) => BREWING_INGREDIENTS.has(item) || BOTTLES.has(item),
    slots: '[data-mx-ui="brewing-screen-slot"]',
    target: (item) => `:nth-match([data-mx-ui="brewing-screen-slot"], ${BOTTLES.has(item) ? '3' : '2'})`,
    // A powder that became charges is still in the stand.
    stacks: ({ brewing }) => [...brewing.bottles, brewing.ingredient, brewing.fuel, brewing.fuelCharges > 0 ? { item: 'blaze_powder', count: 1 } : null],
  },
  { name: 'anvil', block: 'anvil', takes: everything, slots: '[data-anvil-slot]', target: () => '[data-anvil-slot="primary-input"]' },
  {
    name: 'enchanting table', block: 'enchanting_table', takes: everything, slots: '[data-enchanting-slot]',
    target: () => ':nth-match([data-enchanting-slot], 1)',
  },
]

const FEET = { x: 8.5, y: 200, z: 8.5 }
const TABLE = Result.getOrThrow(blockPositionOfPosition(position(PositionAxis(8), PositionAxis(201), PositionAxis(6))))
const PARTS = 4
const EMPTY_HAND = 8
const HOTBAR_BATCH = 8
const MAIN_BATCH = 27

const screenOf = ({ block }: Container): string => block === 'brewing_stand' ? '#brewing-root' : '#inventory-root'

/** Where each item of a batch starts. A number key reaches only the hotbar, and so does the hand. */
const startSlots = (container: Container, gesture: Gesture): ReadonlyArray<number> => {
  const hotbar = Array.from({ length: HOTBAR_BATCH }, (_, index) => index)
  if (container.name === 'hotbar') return hotbar.map((index) => 9 + index)
  if (container.name === 'inventory' || container.byHand === true || gesture === 'number key') return hotbar
  return Array.from({ length: MAIN_BATCH }, (_, index) => 9 + index)
}

const sourceSelector = (container: Container, slot: number): string => {
  if (container.name === 'chest') return `[data-interaction-region="player"][data-interaction-slot="${String(slot)}"]`
  return slot < 9 ? region('hotbar', slot) : region('main', slot - 9)
}

/**
 * A key takes effect in a 20 Hz tick, and most drawn frames run none. A snapshot is served between
 * two frames, so the first tick after it has read every key pressed before it.
 */
const settledSnapshot = async (page: Page): Promise<Snapshot> => {
  const read = (): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')
  const pressed = await read()
  let settled = pressed
  await expect.poll(async () => {
    settled = await read()
    return settled.environmentalContact.simulationElapsedSecs
  }, { intervals: [25] }).toBeGreaterThan(pressed.environmentalContact.simulationElapsedSecs)
  return settled
}

const countIn = (stacks: ReadonlyArray<Stack>, item: ItemType): number =>
  stacks.reduce((sum, stack) => sum + (stack?.item === item ? stack.count ?? 1 : 0), 0)

const digit = (page: Page, slot: number): Promise<void> => page.keyboard.press(`Digit${String(slot + 1)}`)

const openContainer = async (page: Page, container: Container, hand: number): Promise<void> => {
  await ensurePointerLock(page)
  await digit(page, hand)
  if (container.block === undefined) await page.keyboard.press('KeyE')
  else {
    await lookAtPoint(page, centreOf(TABLE))
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
  }
  await expect(page.locator(screenOf(container)).locator(container.slots).first()).toBeVisible()
}

const closeContainer = async (page: Page, container: Container): Promise<void> => {
  await page.keyboard.press('KeyE')
  await expect(page.locator(screenOf(container))).toBeHidden()
}

/** How many items the container's slots show. Each world starts with an empty container, so they are all the item moved. */
const shownCount = (page: Page, container: Container): Promise<number> =>
  page.locator(screenOf(container)).locator(container.slots).evaluateAll((slots) => slots.reduce((sum, slot) =>
    sum + (slot.hasAttribute('data-empty') ? 0 : Number(slot.querySelector('[data-mx-ui="slot-count"]')?.textContent || 1)), 0))

const act = async (page: Page, gesture: Gesture, source: Locator, target: Locator, keys: { source: number; target: number }): Promise<void> => {
  // Forced, because a slot the screen has disabled is an answer and not something to wait for.
  const force = { force: true } as const
  switch (gesture) {
    case 'left click':
    case 'drop':
      await source.click(force)
      await target.click(force)
      return
    case 'right click':
      await source.click(force)
      await target.click({ ...force, button: 'right' })
      return
    case 'shift click': return source.click({ ...force, modifiers: ['Shift'] })
    case 'drag': return source.dragTo(target, force)
    case 'number key':
      // The key swaps the hovered slot with that hotbar slot, so into the hotbar it is pressed over the source.
      await (keys.source < 9 ? target : source).hover(force)
      return digit(page, keys.source < 9 ? keys.source : keys.target)
  }
}

type Outcome = {
  readonly defect?: string
  readonly diagnostic?: string
  /** The world no longer is what the next item needs. */
  readonly dirty: boolean
}

/** Where every one of an item is: in the container, elsewhere on the player, or on the ground. */
type Whereabouts = { readonly inside: number; readonly outside: number; readonly ground: number }

const whereIs = async (page: Page, container: Container, item: ItemType, snapshot: Snapshot): Promise<Whereabouts> => {
  const inside = container.stacks === undefined ? await shownCount(page, container) : countIn(container.stacks(snapshot), item)
  const { slots, equipment } = snapshot.inventory
  const carried = countIn([...slots, ...Object.values(equipment)], item)
  return {
    inside,
    // The player's own screen shows only what the player carries.
    outside: carried - (container.block === undefined ? inside : 0),
    ground: countIn(snapshot.entities.flatMap(({ item: lying, count }) => lying === undefined ? [] : [{ item: lying, ...(count === undefined ? {} : { count }) }]), item),
  }
}

const tryItem = async (
  page: Page, container: Container, gesture: Gesture, item: ItemType, slot: number, place: number, count: number,
): Promise<Outcome> => {
  const screen = page.locator(screenOf(container))
  const source = screen.locator(sourceSelector(container, slot))
  const target = screen.locator(container.target(item, place))
  const diagnose = gesture === 'shift click' && container.name === 'off hand'
    && (item === 'diamond_leggings' || item === 'leather_boots')
  const missing = (defect: string): Outcome => ({
    defect,
    ...(diagnose ? { diagnostic: JSON.stringify({
      item, slot, source: sourceSelector(container, slot), before: null, afterClick: null, reason: defect,
    }) } : {}),
    dirty: false,
  })
  if (await source.count() === 0) return missing('the screen shows no slot to take the item from')
  if (await target.count() === 0) return missing('the screen shows no slot to put the item into')

  const start = await settledSnapshot(page)
  const before = await whereIs(page, container, item, start)
  const total = before.inside + before.outside + before.ground

  await act(page, gesture, source, target, { source: slot, target: place })
  let snapshot = await settledSnapshot(page)
  const clicked = snapshot
  let after = await whereIs(page, container, item, snapshot)
  // Whatever is still on the pointer goes back where it came from.
  if (after.inside + after.outside + after.ground !== total || snapshot.chestUi.selectedSlot !== null) {
    await source.click({ force: true })
    snapshot = await settledSnapshot(page)
    after = await whereIs(page, container, item, snapshot)
  }
  const moved = after.inside - before.inside
  const change = after.inside + after.outside + after.ground - total
  const worn = JSON.stringify(snapshot.inventory.equipment) !== JSON.stringify(start.inventory.equipment)
  const dirty = moved !== 0 || change !== 0 || after.ground !== before.ground || worn
  const roomLeft = container.roomy === true && change === 0 && !worn
  const outcome = (defect?: string): Outcome => ({
    ...(defect === undefined ? {} : { defect }),
    ...(defect !== undefined && diagnose
      ? { diagnostic: JSON.stringify({
          item, slot, source: sourceSelector(container, slot),
          before: start.inventory, afterClick: clicked.inventory, afterCleanup: snapshot.inventory,
        }) }
      : {}),
    dirty: dirty && !roomLeft,
  })
  if (change < 0) return outcome('items vanished')
  if (change > 0) return outcome(moved > 0 ? 'the container shows items the player still has' : 'items appeared')
  if (after.ground !== before.ground) return outcome('items fell to the ground')
  if (gesture === 'shift click' && container.block === undefined && isWorn(item) && !worn) return outcome('a shift click did not put it on')
  if (!container.takes(item, gesture)) return outcome(moved === 0 ? undefined : 'the container took an item it must refuse')
  if (moved === 0) return outcome(gesture === 'drop' ? 'nothing could be put in, so nothing could be dropped' : 'nothing moved')
  if (gesture === 'right click' && count > 1 && moved !== 1) return outcome('a right click put in more than one')
  if (gesture !== 'drop') return outcome()

  await target.hover({ force: true })
  await page.keyboard.press('KeyQ')
  const dropped = await whereIs(page, container, item, await settledSnapshot(page))
  if (dropped.outside !== after.outside) return outcome('the drop key changed another slot')
  if (after.inside - dropped.inside !== 1) return outcome('the drop key did not drop one')
  if (dropped.ground - after.ground !== 1) return outcome('the dropped item did not reach the ground')
  return outcome()
}

for (const container of CONTAINERS) {
  for (const gesture of GESTURES) {
    for (let part = 0; part < PARTS; part += 1) {
      const tag = container.name === 'chest' && gesture === 'drop'
        ? ['@catalog:t3/X-04', '@catalog:t2/G-02']
        : ['@catalog:t3/X-04']
      test(`t3/X-04 ${gesture}, ${container.name}, part ${String(part + 1)} of ${String(PARTS)}`, { tag }, async ({ page }) => {
        const items = ITEM_TYPES.filter((_, index) => index % PARTS === part)
        const slots = startSlots(container, gesture)
        const defects = new Map<string, ItemType[]>()
        const diagnostics: string[] = []
        let next = 0
        // Every pass tries at least one item, so the loop ends after at most one world for each item.
        while (next < items.length) {
          const batch = items.slice(next, next + slots.length)
          // A shift click puts on one of a stack and moves the rest on, so what is worn starts alone.
          const stacks = batch.map((item) => ({ item, count: gesture === 'shift click' && isWorn(item) ? 1 : Math.min(2, maxStackCountForItem(item)) }))
          const first = slots[0]!
          await openSave(page, [...Array.from({ length: first }, () => undefined), ...stacks], {
            blocks: [
              [8, 199, 8, Option.getOrThrow(blockIdOf('stone'))],
              ...(container.block === undefined ? [] : [[TABLE.x, TABLE.y, TABLE.z, Option.getOrThrow(blockIdOf(container.block))] as const]),
            ],
            feetPosition: FEET,
            ticks: 6000,
          })
          if (container.byHand !== true) await openContainer(page, container, EMPTY_HAND)
          for (const [place, { item, count }] of stacks.entries()) {
            next += 1
            if (container.byHand === true) await openContainer(page, container, first + place)
            const { defect, diagnostic, dirty } = await tryItem(page, container, gesture, item, first + place, place, count)
            if (defect !== undefined) defects.set(defect, [...(defects.get(defect) ?? []), item])
            if (diagnostic !== undefined) diagnostics.push(diagnostic)
            if (dirty) break
            if (container.byHand === true) await closeContainer(page, container)
          }
        }
        const report = [...defects].map(([defect, found]) =>
          `${defect}: ${String(found.length)} of ${String(items.length)} items, such as ${found.slice(0, 5).join(', ')}`)
        report.push(...diagnostics)
        expect(report).toEqual([])
      })
    }
  }
}
