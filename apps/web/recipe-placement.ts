import { ingredientMatches, itemStacksCanMerge, maxStackCountForStack, type CraftingIngredient, type Recipe } from '@nerima-games/mc-kernel'
import type { PlayerStorage } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import { contentAt, withContentAt, withCount, type HeldItem } from './slot-moves'
import { returnWorkstationItems } from './workstation-items'

type Placement = Readonly<{ storage: PlayerStorage; names: Map<string, string>; inputs: ReadonlyArray<HeldItem | undefined> }>
type Demand = Readonly<{ index: number; ingredient: CraftingIngredient }>

const demandsOf = (recipe: Recipe, width: 2 | 3): ReadonlyArray<Demand> | undefined => {
  if (recipe._tag === 'Shaped') {
    if (recipe.pattern.width > width || recipe.pattern.height > width) return undefined
    return recipe.pattern.cells.flatMap((ingredient, index) => ingredient === undefined ? [] : [{
      index: Math.floor(index / recipe.pattern.width) * width + index % recipe.pattern.width, ingredient,
    }])
  }
  if (recipe.ingredients.length > width * width) return undefined
  return recipe.ingredients.map((ingredient, index) => ({ index, ingredient }))
}

const compatible = (left: HeldItem, right: HeldItem): boolean =>
  left.name === right.name && left.stack.durability?.current === right.stack.durability?.current
  && left.stack.durability?.max === right.stack.durability?.max
  && itemStacksCanMerge(
    { item: left.stack.item, count: left.stack.count, components: left.stack.components },
    { item: right.stack.item, count: right.stack.count, components: right.stack.components },
  )

type Supply = { readonly item: HeldItem; readonly slots: number[]; count: number; readonly limit: number }

const suppliesOf = (storage: PlayerStorage, names: ReadonlyMap<string, string>): ReadonlyArray<Supply> => {
  const supplies: Supply[] = []
  for (let index = 0; index < storage.inventory.slots.length; index += 1) {
    const item = contentAt(storage, names, { _tag: 'Inventory', slotIndex: index })
    if (item === undefined) continue
    const limit = maxStackCountForStack(item.stack)
    const supply = limit === 1 ? undefined : supplies.find((candidate) => candidate.limit > 1 && compatible(candidate.item, item))
    if (supply === undefined) supplies.push({ item, slots: [index], count: item.stack.count, limit })
    else { supply.slots.push(index); supply.count += item.stack.count }
  }
  return supplies
}

const assignmentOf = (demands: ReadonlyArray<Demand>, supplies: ReadonlyArray<Supply>): ReadonlyArray<number> | undefined => {
  const complete = (1 << demands.length) - 1
  let states = new Map<number, ReadonlyArray<number>>([[0, Array.from({ length: demands.length }, () => -1)]])
  for (const [supplyIndex, supply] of supplies.entries()) {
    let eligible = 0
    for (const [index, demand] of demands.entries()) {
      const matches = ingredientMatches(demand.ingredient, supply.item.stack.item)
      if (Result.isSuccess(matches) && matches.success && demand.ingredient.count <= supply.limit) eligible |= 1 << index
    }
    const next = new Map(states)
    for (const [mask, assignment] of states) {
      const available = eligible & ~mask
      for (let subset = available; subset !== 0; subset = (subset - 1) & available) {
        let required = 0
        for (const [index, demand] of demands.entries()) if ((subset & (1 << index)) !== 0) required += demand.ingredient.count
        const combined = mask | subset
        if (required > supply.count || next.has(combined)) continue
        const allocated = [...assignment]
        for (let index = 0; index < demands.length; index += 1) if ((subset & (1 << index)) !== 0) allocated[index] = supplyIndex
        next.set(combined, allocated)
      }
    }
    states = next
    if (states.has(complete)) return states.get(complete)
  }
  return states.get(complete)
}

export const planRecipePlacement = (
  recipe: Recipe,
  width: 2 | 3,
  storage: PlayerStorage,
  names: ReadonlyMap<string, string>,
  oldInputs: ReadonlyArray<HeldItem | undefined>,
): Placement | undefined => {
  const demands = demandsOf(recipe, width)
  if (demands === undefined) return undefined
  const returned = returnWorkstationItems(storage, names, oldInputs.filter((item): item is HeldItem => item !== undefined))
  if (returned.overflow.length > 0) return undefined
  const supplies = suppliesOf(returned.storage, returned.names)
  const assignment = assignmentOf(demands, supplies)
  if (assignment === undefined) return undefined
  let result = returned.storage
  const resultNames = new Map(returned.names)
  const inputs: Array<HeldItem | undefined> = Array.from({ length: width * width }, () => undefined)
  for (const [index, demand] of demands.entries()) {
    const supplyIndex = assignment[index]
    if (supplyIndex === undefined) return undefined
    const supply = supplies[supplyIndex]
    if (supply === undefined) return undefined
    let remaining: number = demand.ingredient.count
    for (const slotIndex of supply.slots) {
      const location = { _tag: 'Inventory', slotIndex } as const
      const item = contentAt(result, resultNames, location)
      if (item === undefined) continue
      const taken = Math.min(remaining, item.stack.count)
      const rest = withCount(item, item.stack.count - taken)
      result = withContentAt(result, location, rest)
      if (rest === undefined) resultNames.delete(String(slotIndex))
      remaining -= taken
      if (remaining === 0) break
    }
    if (remaining !== 0) return undefined
    inputs[demand.index] = withCount(supply.item, demand.ingredient.count)
  }
  return { storage: result, names: resultNames, inputs }
}
