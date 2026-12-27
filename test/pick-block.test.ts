import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, itemStack, StackCount } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage, type PlayerStorage } from '@nerima-games/mc-sim'
import { makeGameplayFrameState } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result } from 'effect'

import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { createHostPickBlock, movePickedMetadata } from '../apps/web/tick/pick-block'

type Slots = PlayerStorage['inventory']['slots']

const dirt = Result.getOrThrow(itemStack('dirt', StackCount(3)))
const stone = Result.getOrThrow(itemStack('stone', StackCount(5)))
const slots = (entries: Readonly<Record<number, Slots[number]>>): Slots =>
  emptyPlayerStorage().inventory.slots.map((_, index) => entries[index])

const named = (entries: Readonly<Record<number, string>>) => {
  const store = createItemMetadataStore()
  for (const [index, name] of Object.entries(entries)) store.customNames.set(index, name)
  return store
}

describe('pick block item metadata', () => {
  it('stays put when the picked block was already in the hotbar', () => {
    const store = named({ 0: 'held', 2: 'picked' })
    const same = slots({ 0: dirt, 2: stone })

    movePickedMetadata(store, same, same)

    expect([...store.customNames]).toEqual([['0', 'held'], ['2', 'picked']])
  })

  it('swaps names with the main slot the picked stack came from', () => {
    const store = named({ 0: 'held', 20: 'picked' })

    movePickedMetadata(store, slots({ 0: dirt, 20: stone }), slots({ 0: stone, 20: dirt }))

    expect(Object.fromEntries(store.customNames)).toEqual({ 0: 'picked', 20: 'held' })
  })

  it('moves a name into an empty hotbar slot and leaves none behind', () => {
    const store = named({ 9: 'picked' })

    movePickedMetadata(store, slots({ 9: stone }), slots({ 1: stone }))

    expect(Object.fromEntries(store.customNames)).toEqual({ 1: 'picked' })
  })

  it('follows the displaced stack to the main slot a created block pushed it to', () => {
    const store = named({ 0: 'held' })

    movePickedMetadata(store, slots({ 0: dirt }), slots({ 0: stone, 9: dirt }))

    expect(Object.fromEntries(store.customNames)).toEqual({ 9: 'held' })
  })

  it('drops the name of a stack a created block discarded', () => {
    const store = named({ 0: 'held' })
    const full = Object.fromEntries(emptyPlayerStorage().inventory.slots.map((_, index) => [index, dirt]))

    movePickedMetadata(store, slots(full), slots({ ...full, 0: stone }))

    expect(store.customNames.size).toBe(0)
  })

  it('clears a stale name from the empty slot a block was created in', () => {
    const store = named({ 0: 'stale' })

    movePickedMetadata(store, slots({}), slots({ 0: stone }))

    expect(store.customNames.size).toBe(0)
  })
})

describe('pick block beside another change in the same tick', () => {
  const moreDirt = Result.getOrThrow(itemStack('dirt', StackCount(4)))
  const sword = Result.getOrThrow(itemStack('wooden_sword', StackCount(1)))

  it('follows the swap when mined loot also lands in an earlier hotbar slot', () => {
    const store = named({ 4: 'sword' })

    movePickedMetadata(store, slots({ 0: dirt, 4: sword, 20: stone }), slots({ 0: moreDirt, 4: stone, 20: sword }))

    expect(Object.fromEntries(store.customNames)).toEqual({ 20: 'sword' })
  })

  it('keeps a name on a stack whose count alone changed', () => {
    const store = named({ 0: 'dirt' })

    movePickedMetadata(store, slots({ 0: moreDirt, 2: stone }), slots({ 0: dirt, 2: stone }))

    expect(Object.fromEntries(store.customNames)).toEqual({ 0: 'dirt' })
  })
})

describe('pick block in the frame', () => {
  it.effect('moves a name as soon as the stages moved its stack, before the result arrives', () => Effect.gen(function* () {
    const store = named({ 9: 'picked' })
    let inventory = slots({ 9: stone })
    const pick = createHostPickBlock({
      gameplayState: yield* makeGameplayFrameState,
      mode: 'survival',
      targetedBlock: () => Effect.succeed({ block: Option.getOrThrow(blockIdOf('stone')) }),
      blockTypeOfId: () => Result.succeed('stone'),
      slots: Effect.sync(() => inventory),
      selectedHotbarIndex: () => 1,
      selectHotbarIndex: () => undefined,
      metadata: store,
      onPicked: () => undefined,
    })

    yield* pick.request
    inventory = slots({ 1: stone })
    yield* pick.follow
    yield* pick.follow

    expect(Object.fromEntries(store.customNames)).toEqual({ 1: 'picked' })
  }))
})
