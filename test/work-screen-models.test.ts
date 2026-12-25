import { FixedDurationSecs } from '@nerima-games/mc-kernel'
import { emptyFurnaceState, itemStack } from '@nerima-games/mc-sim'
import { ENCHANTMENT_IDS } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { createContainerMachineStatus } from '../apps/web/container-machine-status'
import { containerScreenOf, enchantingScreenOffer, furnaceReadings, machineReadings } from '../apps/web/work-screen-models'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const stack = (item: Parameters<typeof itemStack>[0], count: number) => Result.getOrThrow(itemStack(item, count))
const furnace = Result.getOrThrow(emptyFurnaceState())

describe('furnace readings', () => {
  it('counts the items the burning and the waiting fuel can still cook', () => {
    expect(furnaceReadings({ ...furnace, fuel: stack('coal', 2), fuelTimeRemainingSecs: FixedDurationSecs(5) }, 10))
      .toEqual({ fuelItemsRemaining: 16.5, cookingSecondsRemaining: 10 })
  })

  it('never reports an empty furnace while a little fuel still burns', () => {
    expect(furnaceReadings({ ...furnace, fuelTimeRemainingSecs: FixedDurationSecs(0.01) }, 10).fuelItemsRemaining).toBe(0.1)
    expect(furnaceReadings(furnace, 10).fuelItemsRemaining).toBe(0)
  })

  it('counts down the item now cooking and shows zero without a recipe', () => {
    expect(furnaceReadings({ ...furnace, cookProgressSecs: FixedDurationSecs(3.2) }, 10).cookingSecondsRemaining).toBe(7)
    expect(furnaceReadings({ ...furnace, cookProgressSecs: FixedDurationSecs(12) }, 10).cookingSecondsRemaining).toBe(0)
    expect(furnaceReadings(furnace, undefined).cookingSecondsRemaining).toBe(0)
  })
})

describe('container screens', () => {
  it.each([
    ['chest', { screen: 'container', kind: 'chest' }],
    ['shulker_box', { screen: 'container', kind: 'shulker' }],
    ['dropper', { screen: 'container', kind: 'chest' }],
    ['hopper', { screen: 'machine', kind: 'hopper' }],
    ['dispenser', { screen: 'machine', kind: 'dispenser' }],
    [undefined, { screen: 'container', kind: 'chest' }],
  ] as const)('shows %s as %o', (kind, expected) => {
    expect(containerScreenOf(kind)).toEqual(expected)
  })

  it('names the container a hopper feeds, or says there is none', () => {
    const status = createContainerMachineStatus()
    expect(machineReadings('hopper', 'h', status)).toEqual({ powered: false, detail: { ja: '向いている先のコンテナ', en: 'the container it faces' } })
    status.recordHopper('h', { powered: true, target: 'chest' })
    expect(machineReadings('hopper', 'h', status)).toEqual({ powered: true, detail: { ja: 'チェスト', en: 'Chest' } })
    status.recordHopper('h', { powered: false, target: null })
    expect(machineReadings('hopper', 'h', status).detail.en).toBe('the space it faces (no container)')
  })

  it('names the item a dispenser released', () => {
    const status = createContainerMachineStatus()
    expect(machineReadings('dispenser', 'd', status).powered).toBe(false)
    status.recordDispensed('d', 'dirt')
    expect(machineReadings('dispenser', 'd', status)).toEqual({ powered: true, detail: { ja: '土', en: 'Dirt' } })
  })
})

describe('enchanting offers', () => {
  const offer = { enchantments: [{ id: 'efficiency', level: 1 }], requiredPlayerLevel: 9, lapisCost: 1 } as const

  it('names every enchantment in both languages', () => {
    const unnamed = ENCHANTMENT_IDS.filter((id) => {
      const { effect } = enchantingScreenOffer({ ...offer, enchantments: [{ id, level: 1 }] }, undefined)
      return effect.en.startsWith(`${id} `) || effect.ja === effect.en
    })
    expect(unnamed).toEqual([])
  })

  it('names every enchantment one offer adds', () => {
    const both = enchantingScreenOffer({
      ...offer, enchantments: [{ id: 'efficiency', level: 4 }, { id: 'unbreaking', level: 3 }],
    }, undefined)
    expect(both.effect).toEqual({ ja: '効率強化 4、耐久力 3', en: 'Efficiency 4, Unbreaking 3' })
  })

  it('tells the level an offer needs from the levels it takes', () => {
    expect(enchantingScreenOffer({ ...offer, requiredPlayerLevel: 8, lapisCost: 1 }, undefined))
      .toMatchObject({ requiredLevel: 8, levelCost: 1, lapisCost: 1 })
    expect(enchantingScreenOffer(offer, undefined)).not.toHaveProperty('reason')
  })

  it.each([
    ['insufficient_level', 'level'], ['insufficient_lapis', 'lapis'], ['no_item', 'item'], ['incompatible_item', 'item'],
  ] as const)('explains %s as %s', (rejection, reason) => {
    expect(enchantingScreenOffer(offer, rejection).reason).toBe(reason)
  })
})

describe('container screen selection', () => {
  const open = (kind: 'chest' | 'shulker_box' | 'hopper' | 'dispenser', slots: number) => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.activeChestContainer = { kind, slots: Array.from({ length: slots }, () => null) }
    harness.runtime.setInventoryOpen(true, 'chest')
    return harness
  }

  it.each([['chest', 'chest'], ['shulker_box', 'shulker']] as const)('renders a %s in the container view', (kind, shown) => {
    const { views } = open(kind, 27)
    expect(views.mountScreen).toHaveBeenLastCalledWith('chest')
    expect(views.chestView.render).toHaveBeenLastCalledWith(expect.objectContaining({ kind: shown }), expect.anything())
    expect(views.machineView.render).not.toHaveBeenCalled()
  })

  it.each([['hopper', 5], ['dispenser', 9]] as const)('renders a %s in the machine view', (kind, slots) => {
    const { views } = open(kind, slots)
    expect(views.mountScreen).toHaveBeenLastCalledWith('machine')
    expect(views.machineView.render).toHaveBeenLastCalledWith(expect.objectContaining({ kind, powered: false }), expect.anything())
    expect(views.chestView.render).not.toHaveBeenCalled()
  })

  it('forgets an earlier release when a dispenser is opened again', () => {
    const harness = open('dispenser', 9)
    const status = harness.context.containerMachineStatus as ReturnType<typeof createContainerMachineStatus>
    status.recordDispensed('chest-42', 'dirt')
    harness.runtime.renderPlayerUi()
    expect(harness.views.machineView.render).toHaveBeenLastCalledWith(expect.objectContaining({ powered: true }), expect.anything())
    harness.runtime.setInventoryOpen(true, 'player')
    harness.runtime.setInventoryOpen(true, 'chest')
    expect(harness.views.machineView.render).toHaveBeenLastCalledWith(expect.objectContaining({ powered: false }), expect.anything())
  })
})
