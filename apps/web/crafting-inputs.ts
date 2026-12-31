import type { CraftGrid, CraftResult, PlayerStorage, RecipeMatch } from '@nerima-games/mc-sim'
import { withCount, type HeldItem } from './slot-moves'
import { returnWorkstationItems } from './workstation-items'

export const craftingGrid = (grid: CraftGrid, inputs: ReadonlyArray<HeldItem | undefined>): CraftGrid => ({
  ...grid,
  cells: inputs.map((input) => input === undefined ? undefined : {
    item: input.stack.item, count: input.stack.count, components: input.stack.components,
  }),
})

type CraftInputsResult =
  | { result: Extract<CraftResult, { _tag: 'NoMatch' | 'NoRoom' }> }
  | {
    result: Extract<CraftResult, { _tag: 'Crafted' }>
    storage: PlayerStorage
    names: Map<string, string>
    inputs: Array<HeldItem | undefined>
  }

export const craftInputs = (
  storage: PlayerStorage,
  names: ReadonlyMap<string, string>,
  inputs: ReadonlyArray<HeldItem | undefined>,
  match: RecipeMatch,
): CraftInputsResult => {
  if (match._tag === 'NoMatch') return { result: { _tag: 'NoMatch' } }
  const returned = returnWorkstationItems(storage, names, [{ stack: match.output, name: undefined }])
  if (returned.overflow.length > 0) return { result: { _tag: 'NoRoom' } }
  return {
    result: { _tag: 'Crafted', recipeId: match.recipe.id, output: match.output },
    storage: returned.storage,
    names: returned.names,
    inputs: inputs.map((input) => input === undefined ? undefined : withCount(input, input.stack.count - 1)),
  }
}
