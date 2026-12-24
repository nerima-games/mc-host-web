import { emptyInventory, itemStack, makeInventoryService } from '@nerima-games/mc-sim'
import { CreativeHotbarIndexSchema, type CreativeTakeItemOperation } from '@nerima-games/mx-ui'
import { Effect, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createCreativeInventoryActions } from '../apps/web/creative-inventory-actions'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'

const hotbar = Schema.decodeUnknownSync(CreativeHotbarIndexSchema)
const operation = (itemId: CreativeTakeItemOperation['itemId']): CreativeTakeItemOperation => ({ kind: 'take-item', itemId })
const stack = (item: Parameters<typeof itemStack>[0], count: number) => Result.getOrThrow(itemStack(item, count))

const setup = (held: ReadonlyArray<ReturnType<typeof stack> | undefined> = [stack('dirt', 5), stack('stone', 7)]) => {
  const inventory = Effect.runSync(makeInventoryService({
    slots: [...held, ...emptyInventory().slots.slice(held.length)],
  }))
  const metadata = createItemMetadataStore()
  const onChange = vi.fn()
  let selected = 1
  const actions = createCreativeInventoryActions({
    inventory,
    copyItemMetadata: metadata.copyItemMetadata,
    deleteItemMetadata: metadata.deleteItemMetadata,
    getSelectedHotbarIndex: () => selected,
    setSelectedHotbarIndex: (index) => { selected = index },
    commit: (change) => {
      Effect.runSync(change)
      onChange()
    },
  })
  return { actions, metadata, onChange, selected: () => selected, slot: (index: number) => Effect.runSync(inventory.getSlot(index)) }
}

describe('creative inventory actions', () => {
  it('takes one item, and a full stack of what the item allows', () => {
    const { actions, onChange, slot } = setup()

    actions.onTake(operation('dirt'))
    expect(slot(0)).toMatchObject({ item: 'dirt', count: 6 })
    actions.onTakeStack(operation('oak_planks'))
    expect(slot(2)).toMatchObject({ item: 'oak_planks', count: 64 })
    actions.onTakeStack(operation('diamond_pickaxe'))
    expect(slot(3)).toMatchObject({ item: 'diamond_pickaxe', count: 1 })
    expect(slot(4)).toBeUndefined()
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('replaces the selected slot when the hotbar is full', () => {
    const { actions, metadata, slot } = setup(Array.from({ length: 9 }, () => stack('stone', 64)))
    metadata.customNames.set('1', 'Mine')

    actions.onTake(operation('dirt'))

    expect([slot(0)?.item, slot(1), slot(9)]).toMatchObject(['stone', { item: 'dirt', count: 1 }, undefined])
    expect(metadata.customNames.has('1')).toBe(false)
    actions.onTakeStack(operation('dirt'))
    expect(slot(1)).toMatchObject({ item: 'dirt', count: 64 })
    actions.onTake(operation('dirt'))
    expect(slot(1)).toMatchObject({ item: 'dirt', count: 64 })
    expect(slot(9)).toBeUndefined()
  })

  it('puts an item in the hotbar even when a hidden slot holds the same item', () => {
    const { actions, slot } = setup([stack('stone', 7), ...Array.from({ length: 8 }, () => undefined), stack('dirt', 5)])

    actions.onTake(operation('dirt'))

    expect(slot(1)).toMatchObject({ item: 'dirt', count: 1 })
    expect(slot(9)).toMatchObject({ item: 'dirt', count: 5 })
  })

  it('selects the hotbar slot that is pressed', () => {
    const { actions, selected } = setup()

    actions.onHotbarActivate(hotbar(4))

    expect(selected()).toBe(4)
  })

  it('discards the dragged hotbar stack, or the selected one when the trash is pressed', () => {
    const { actions, metadata, onChange, slot } = setup()
    metadata.customNames.set('0', 'Mine')

    actions.onDiscard({ kind: 'catalog', operation: operation('dirt') })
    expect(onChange).not.toHaveBeenCalled()
    actions.onDiscard({ kind: 'hotbar', index: hotbar(0) })
    expect([slot(0), slot(1)?.item, metadata.customNames.has('0')]).toEqual([undefined, 'stone', false])
    actions.onDiscard(null)
    expect(slot(1)).toBeUndefined()
  })

  it('replaces a hotbar slot with the item dropped from the catalog', () => {
    const { actions, metadata, slot } = setup()
    metadata.customNames.set('0', 'Mine')

    actions.onDropToHotbar({ kind: 'catalog', operation: operation('diamond_pickaxe') }, hotbar(0))

    expect(slot(0)).toMatchObject({ item: 'diamond_pickaxe', count: 1 })
    expect(slot(0)?.durability).toBeDefined()
    expect(metadata.customNames.has('0')).toBe(false)
  })

  it('swaps two hotbar slots together with their names', () => {
    const { actions, metadata, onChange, slot } = setup()
    metadata.customNames.set('0', 'Mine')

    actions.onDropToHotbar({ kind: 'hotbar', index: hotbar(0) }, hotbar(1))
    expect([slot(0)?.item, slot(1)?.item]).toEqual(['stone', 'dirt'])
    expect([...metadata.customNames]).toEqual([['1', 'Mine']])

    actions.onDropToHotbar({ kind: 'hotbar', index: hotbar(1) }, hotbar(1))
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
