import { consumableComponentOf, foodDefinitionOf } from '@nerima-games/mc-kernel'
import type { ItemStack, Vitals } from '@nerima-games/mc-sim'
import { resolveFoodUse } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

/** A held use press that reached a food item or a potion, and how long it has lasted in simulation time. */
export type Eating = Readonly<{
  slotIndex: number
  item: ItemStack['item']
  elapsedMillis: number
}>

const DRINK_SECONDS = 1.6

export type EatingTick = Readonly<{
  holding: boolean
  slotIndex: number
  item: ItemStack['item'] | undefined
  vitals: Vitals
  deltaSecs: number
}>

export const isFoodItem = (item: ItemStack['item']): boolean => foodDefinitionOf(item) !== undefined

export const isDrinkableItem = (item: ItemStack['item']): boolean =>
  item === 'water_bottle' || item === 'awkward_potion' || item.startsWith('potion_of_')

const consumeSecondsOf = (item: ItemStack['item']): number | undefined =>
  isDrinkableItem(item) ? DRINK_SECONDS : consumableComponentOf(item)?.consumeSeconds

export const startEating = (slotIndex: number, item: ItemStack['item']): Eating => ({ slotIndex, item, elapsedMillis: 0 })

const canEat = (item: ItemStack['item'], vitals: Vitals): boolean => {
  if (isDrinkableItem(item)) return true
  const use = resolveFoodUse({ held: item, vitals })
  return Result.isSuccess(use) && use.success._tag === 'consume'
}

/**
 * Advance a press by one simulation tick. The press ends on release, on a change
 * of slot or item, and when the player can no longer consume the item. `consumed`
 * names the item to use once; a press still held then starts over.
 */
export const advanceEating = (
  eating: Eating | undefined,
  tick: EatingTick,
): Readonly<{ eating: Eating | undefined; consumed: ItemStack['item'] | undefined }> => {
  const consumeSeconds = eating === undefined ? undefined : consumeSecondsOf(eating.item)
  if (
    eating === undefined || consumeSeconds === undefined || !tick.holding
    || tick.slotIndex !== eating.slotIndex || tick.item !== eating.item || !canEat(eating.item, tick.vitals)
  ) return { eating: undefined, consumed: undefined }
  const elapsedMillis = eating.elapsedMillis + Math.round(tick.deltaSecs * 1000)
  return elapsedMillis < Math.round(consumeSeconds * 1000)
    ? { eating: { ...eating, elapsedMillis }, consumed: undefined }
    : { eating: startEating(eating.slotIndex, eating.item), consumed: eating.item }
}
