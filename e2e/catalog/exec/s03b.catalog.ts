import { expect, type Locator, type Page } from '@playwright/test'
import {
  ITEM_TYPES,
  PositionAxis,
  VANILLA_FUEL_RULES,
  VANILLA_SMELTING_RECIPES,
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
 * An item the container takes must arrive, any other must stay where it was, and
 * neither may change how many of the item there are. What a container takes, and what
 * each gesture does, are vanilla's rules and not this game's.
 */

const GESTURES = ['left click', 'right click', 'shift click', 'drag', 'number key', 'drop'] as const
type Gesture = (typeof GESTURES)[number]

type Stack = { readonly item: string; readonly count?: number } | null | undefined
type Snapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<Stack>; readonly equipment: Readonly<Record<string, Stack>> }
  readonly containerStorage: { readonly containers: ReadonlyArray<{ readonly slots: ReadonlyArray<Stack> }> }
  readonly chestUi: { readonly selectedSlot: unknown }
}

type Container = {
  readonly name: string
  /** The block that opens the screen; the player's own screen when absent. */
  readonly block?: BlockType
  /** Every slot of the container on screen. */
  readonly slots: string
  /** The slot an item is put into, for the item at this place in the batch. */
  readonly target: (item: ItemType, place: number) => string
  /** What the container holds, when the game's snapshot tells it. */
  readonly stacks?: (snapshot: Snapshot) => ReadonlyArray<Stack>
  readonly takes: (item: ItemType, gesture: Gesture) => boolean
  /** The game puts in the item in hand, so it is selected before a left click. */
  readonly byHand?: true
  /** Items do not share a target, so the next item can follow without a new world. */
  readonly roomy?: true
}

const SMELTED = new Set<string>(VANILLA_SMELTING_RECIPES.map(({ input }) => input))
const FUELS = new Set<string>(VANILLA_FUEL_RULES.map(({ fuel }) => fuel))
const BREWED = new Set<string>([
  'blaze_powder', 'nether_wart', 'redstone', 'glowstone_dust', 'fermented_spider_eye', 'gunpowder', 'dragon_breath',
  'sugar', 'rabbit_foot', 'glistering_melon_slice', 'spider_eye', 'pufferfish', 'magma_cream', 'golden_carrot',
  'ghast_tear', 'turtle_helmet', 'phantom_membrane', 'glass_bottle', 'potion', 'splash_potion', 'lingering_potion',
])
const ARMOUR: ReadonlyArray<RegExp> = [
  /_helmet$|^carved_pumpkin$|_head$|_skull$/, /_chestplate$|^elytra$/, /_leggings$/, /_boots$/,
]
const EQUIPMENT = ['head', 'chest', 'legs', 'feet'] as const

const region = (name: string, index: number): string => `[data-region="${name}"] [data-slot-index="${String(index)}"]`
const everything = (): boolean => true

const CONTAINERS: ReadonlyArray<Container> = [
  {
    name: 'hotbar', roomy: true, takes: everything, slots: '[data-region="hotbar"] [data-slot-index]',
    target: (_, place) => region('hotbar', place), stacks: ({ inventory }) => inventory.slots.slice(0, 9),
  },
  {
    name: 'inventory', roomy: true, takes: everything, slots: '[data-region="main"] [data-slot-index]',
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
    name: 'furnace', block: 'furnace', byHand: true, takes: (item) => SMELTED.has(item) || FUELS.has(item),
    slots: '[data-furnace-slot]', target: (item) => `[data-furnace-slot="${SMELTED.has(item) ? 'input' : 'fuel'}"]`,
  },
  {
    name: 'brewing stand', block: 'brewing_stand', byHand: true, takes: (item) => BREWED.has(item),
    slots: '[data-mx-ui="brewing-screen-slot"]', target: () => ':nth-match([data-mx-ui="brewing-screen-slot"], 2)',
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

/** Clicks and keys take effect at a frame boundary, before the snapshots asked for after them. */
const settledSnapshot = async (page: Page): Promise<Snapshot> => {
  await callQa<Snapshot>(page, 'gameplay.snapshot')
  return callQa<Snapshot>(page, 'gameplay.snapshot')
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

/** Text and label of the container's slots, which change when an item enters one. */
const shown = (page: Page, container: Container): Promise<string> =>
  page.locator(screenOf(container)).locator(container.slots).evaluateAll((slots) =>
    slots.map((slot) => `${slot.getAttribute('aria-label') ?? ''} ${slot.textContent}`).join('|'))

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

type Outcome = { readonly defect?: string; readonly dirty: boolean }

const tryItem = async (
  page: Page, container: Container, gesture: Gesture, item: ItemType, slot: number, place: number, count: number,
): Promise<Outcome> => {
  const screen = page.locator(screenOf(container))
  const source = screen.locator(sourceSelector(container, slot))
  const target = screen.locator(container.target(item, place))
  if (await source.count() === 0) return { defect: 'the screen shows no slot to take the item from', dirty: false }
  if (await target.count() === 0) return { defect: 'the screen shows no slot to put the item into', dirty: false }

  const before = await settledSnapshot(page)
  const labels = await shown(page, container)
  const inside = (snapshot: Snapshot): number => countIn(container.stacks?.(snapshot) ?? [], item)
  const outside = (snapshot: Snapshot): number =>
    countIn(snapshot.inventory.slots, item) - (container.name === 'hotbar' || container.name === 'inventory' ? inside(snapshot) : 0)

  await act(page, gesture, source, target, { source: slot, target: place })
  let after = await settledSnapshot(page)
  const arrived = async (): Promise<number> => {
    if (container.stacks !== undefined) return inside(after) - inside(before)
    return await shown(page, container) === labels ? 0 : outside(before) - outside(after)
  }
  // Whatever is still on the pointer goes back where it came from.
  if (outside(before) - outside(after) !== await arrived() || after.chestUi.selectedSlot !== null) {
    await source.click({ force: true })
    after = await settledSnapshot(page)
  }
  const moved = await arrived()
  const lost = outside(before) - outside(after) - moved
  const dirty = moved !== 0 || lost !== 0
  if (lost !== 0) return { defect: lost > 0 ? 'items vanished' : 'items appeared', dirty }
  if (!container.takes(item, gesture)) return moved === 0 ? { dirty } : { defect: 'the container took an item it must refuse', dirty }
  if (moved === 0) return { defect: gesture === 'drop' ? 'nothing could be put in, so nothing could be dropped' : 'nothing moved', dirty }
  if (gesture === 'right click' && count > 1 && moved !== 1) return { defect: 'a right click put in more than one', dirty }
  if (gesture !== 'drop') return { dirty }

  const held = await shown(page, container)
  await target.hover({ force: true })
  await page.keyboard.press('KeyQ')
  const dropped = await settledSnapshot(page)
  if (outside(dropped) !== outside(after)) return { defect: 'the drop key changed another slot', dirty }
  const left = container.stacks === undefined
    ? await shown(page, container) !== held
    : inside(after) - inside(dropped) === 1
  return left ? { dirty } : { defect: 'the drop key did not drop one', dirty }
}

for (const container of CONTAINERS) {
  for (const gesture of GESTURES) {
    for (let part = 0; part < PARTS; part += 1) {
      test(`t3/X-04 ${gesture}, ${container.name}, part ${String(part + 1)} of ${String(PARTS)}`, { tag: '@catalog:t3/X-04' }, async ({ page }) => {
        const items = ITEM_TYPES.filter((_, index) => index % PARTS === part)
        const slots = startSlots(container, gesture)
        const defects = new Map<string, ItemType[]>()
        let next = 0
        // Every pass tries at least one item, so the loop ends after at most one world for each item.
        while (next < items.length) {
          const batch = items.slice(next, next + slots.length)
          const stacks = batch.map((item) => ({ item, count: Math.min(2, maxStackCountForItem(item)) }))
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
            const { defect, dirty } = await tryItem(page, container, gesture, item, first + place, place, count)
            if (defect !== undefined) defects.set(defect, [...(defects.get(defect) ?? []), item])
            if (dirty && container.roomy !== true) break
            if (container.byHand === true) await closeContainer(page, container)
          }
        }
        const report = [...defects].map(([defect, found]) =>
          `${defect}: ${String(found.length)} of ${String(items.length)} items, such as ${found.slice(0, 5).join(', ')}`)
        expect(report).toEqual([])
      })
    }
  }
}
