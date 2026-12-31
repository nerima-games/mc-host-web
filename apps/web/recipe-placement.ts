import { ingredientMatches, itemStacksCanMerge, maxStackCountForStack, type CraftingIngredient, type Recipe } from '@nerima-games/mc-kernel'
import type { PlayerStorage } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import { contentAt, quickMoveSteps, withContentAt, withCount, type HeldItem } from './slot-moves'

type Placement = Readonly<{ storage: PlayerStorage; names: Map<string, string>; inputs: ReadonlyArray<HeldItem | undefined> }>
type Demand = Readonly<{ index: number; ingredient: CraftingIngredient }>

const returnRecipeItems = (initial: PlayerStorage, initialNames: ReadonlyMap<string, string>, items: ReadonlyArray<HeldItem>) => {
  let storage = initial
  const names = new Map(initialNames)
  const overflow: HeldItem[] = []
  for (const item of items) {
    const targets = storage.inventory.slots.map((_, slotIndex) => {
      const target = { _tag: 'Inventory', slotIndex } as const
      return { target, content: contentAt(storage, names, target) }
    }).filter(({ content }) => content === undefined || content.stack.durability?.max === item.stack.durability?.max)
    const steps = quickMoveSteps(item, targets)
    for (const { target, result } of steps) {
      storage = withContentAt(storage, target, result)
      if (result.name === undefined) names.delete(String(target.slotIndex))
      else names.set(String(target.slotIndex), result.name)
    }
    const remaining = withCount(item, item.stack.count - steps.reduce((sum, step) => sum + step.count, 0))
    if (remaining !== undefined) overflow.push(remaining)
  }
  return { storage, names, overflow }
}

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

type SupplySlot = Readonly<{ index: number; old: boolean; count: number }>
type Supply = { readonly item: HeldItem; readonly slots: SupplySlot[]; count: number; readonly limit: number }

const suppliesOf = (storage: PlayerStorage, names: ReadonlyMap<string, string>, oldInputs: ReadonlyArray<HeldItem | undefined>): ReadonlyArray<Supply> => {
  const supplies: Supply[] = []
  const add = (item: HeldItem, index: number, old: boolean): void => {
    const limit = maxStackCountForStack(item.stack)
    const supply = limit === 1 ? undefined : supplies.find((candidate) => candidate.limit > 1 && compatible(candidate.item, item))
    const slot = { index, old, count: item.stack.count }
    if (supply === undefined) supplies.push({ item, slots: [slot], count: item.stack.count, limit })
    else { supply.slots.push(slot); supply.count += item.stack.count }
  }
  for (let index = 0; index < storage.inventory.slots.length; index += 1) {
    const item = contentAt(storage, names, { _tag: 'Inventory', slotIndex: index })
    if (item === undefined) continue
    add(item, index, false)
  }
  for (const [index, item] of oldInputs.entries()) if (item !== undefined) add(item, index, true)
  for (const supply of supplies) supply.slots.sort((a, b) => Number(a.old) - Number(b.old) || a.count - b.count || a.index - b.index)
  const holdsOld = (supply: Supply): boolean => supply.slots.some((slot) => slot.old)
  supplies.sort((a, b) => Number(holdsOld(a)) - Number(holdsOld(b))
    || Number(a.slots[0]?.old ?? true) - Number(b.slots[0]?.old ?? true)
    || (a.slots[0]?.count ?? 0) - (b.slots[0]?.count ?? 0))
  return supplies
}

const assignmentOf = (demands: ReadonlyArray<Demand>, supplies: ReadonlyArray<Supply>): ReadonlyArray<number> | undefined => {
  const complete = (1 << demands.length) - 1
  type State = Readonly<{ assignment: ReadonlyArray<number>; slots: number }>
  let states = new Map<number, State>([[0, { assignment: Array.from({ length: demands.length }, () => -1), slots: 0 }]])
  for (const [supplyIndex, supply] of supplies.entries()) {
    let eligible = 0
    for (const [index, demand] of demands.entries()) {
      const matches = ingredientMatches(demand.ingredient, supply.item.stack.item)
      if (Result.isSuccess(matches) && matches.success && demand.ingredient.count <= supply.limit) eligible |= 1 << index
    }
    const next = new Map<number, State>()
    for (const [mask, state] of states) {
      const available = eligible & ~mask
      for (let subset = available; ; subset = (subset - 1) & available) {
        let required = 0
        for (const [index, demand] of demands.entries()) if ((subset & (1 << index)) !== 0) required += demand.ingredient.count
        const combined = mask | subset
        const slots = state.slots + Math.ceil((supply.count - required) / supply.limit)
        const previous = next.get(combined)
        if (required <= supply.count && (previous === undefined || slots < previous.slots)) {
          const allocated = [...state.assignment]
          for (let index = 0; index < demands.length; index += 1) if ((subset & (1 << index)) !== 0) allocated[index] = supplyIndex
          next.set(combined, { assignment: allocated, slots })
        }
        if (subset === 0) break
      }
    }
    states = next
  }
  return states.get(complete)?.assignment
}

const allocateIngredients = (
  demands: ReadonlyArray<Demand>,
  width: 2 | 3,
  storage: PlayerStorage,
  names: ReadonlyMap<string, string>,
  oldInputs: ReadonlyArray<HeldItem | undefined>,
): (Placement & Readonly<{ oldInputs: ReadonlyArray<HeldItem | undefined> }>) | undefined => {
  const supplies = suppliesOf(storage, names, oldInputs)
  const assignment = assignmentOf(demands, supplies)
  if (assignment === undefined) return undefined
  let result = storage
  const resultNames = new Map(names)
  const remainingOld = [...oldInputs]
  const inputs: Array<HeldItem | undefined> = Array.from({ length: width * width }, () => undefined)
  for (const [index, demand] of demands.entries()) {
    const supplyIndex = assignment[index]
    if (supplyIndex === undefined) return undefined
    const supply = supplies[supplyIndex]
    if (supply === undefined) return undefined
    let remaining: number = demand.ingredient.count
    for (const source of supply.slots) {
      const location = { _tag: 'Inventory', slotIndex: source.index } as const
      const item = source.old ? remainingOld[source.index] : contentAt(result, resultNames, location)
      if (item === undefined) continue
      const taken = Math.min(remaining, item.stack.count)
      const rest = withCount(item, item.stack.count - taken)
      if (source.old) remainingOld[source.index] = rest
      else {
        result = withContentAt(result, location, rest)
        if (rest === undefined) resultNames.delete(String(source.index))
      }
      remaining -= taken
      if (remaining === 0) break
    }
    if (remaining !== 0) return undefined
    inputs[demand.index] = withCount(supply.item, demand.ingredient.count)
  }
  return { storage: result, names: resultNames, inputs, oldInputs: remainingOld }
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
  const oldItems = oldInputs.filter((item): item is HeldItem => item !== undefined)
  const returned = returnRecipeItems(storage, names, oldItems)
  if (returned.overflow.length === 0) return allocateIngredients(demands, width, returned.storage, returned.names, [])
  const allocated = allocateIngredients(demands, width, storage, names, oldInputs)
  if (allocated === undefined) return undefined
  const remainingOld = allocated.oldInputs.filter((item): item is HeldItem => item !== undefined)
  const afterAllocation = returnRecipeItems(allocated.storage, allocated.names, remainingOld)
  if (afterAllocation.overflow.length === 0) return { storage: afterAllocation.storage, names: afterAllocation.names, inputs: allocated.inputs }
  let emptyStorage = allocated.storage
  const items: HeldItem[] = []
  const preservedNames = new Map(allocated.names)
  for (let slotIndex = 0; slotIndex < allocated.storage.inventory.slots.length; slotIndex += 1) {
    const location = { _tag: 'Inventory', slotIndex } as const
    const item = contentAt(allocated.storage, allocated.names, location)
    if (item !== undefined) items.push(item)
    emptyStorage = withContentAt(emptyStorage, location, undefined)
    preservedNames.delete(String(slotIndex))
  }
  const compacted = returnRecipeItems(emptyStorage, preservedNames, [...items, ...remainingOld])
  if (compacted.overflow.length > 0) return undefined
  return { storage: compacted.storage, names: compacted.names, inputs: allocated.inputs }
}
