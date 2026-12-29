import {
  dataPackLayer,
  DataPackPriority,
  mapDataPackLayer,
  NamespacedResourceLocation,
  recipeDataPackLayerFromUnknown,
  selectDataPackRegistryChecked,
  VANILLA_CRAFTING_RECIPES,
  VANILLA_ITEM_TAG_MEMBERSHIPS,
  type CraftingIngredient,
  type ItemType,
  type Recipe,
  type RecipeTable,
} from '@nerima-games/mc-kernel'
import {
  defineFormat,
  loadFrom,
  SaveKey,
  saveTo,
  type SaveDecodeError,
  type SaveFormat,
  type StorageError,
  StoragePort,
} from '@nerima-games/mc-save'
import { Effect, Option, Result, Schema } from 'effect'

export const RECIPE_PACK_FORMAT_NAME = '@nerima-games/mc-compose/recipe-pack'
export const RECIPE_PACK_KEY: SaveKey = SaveKey('mc-compose/recipe-pack')

export const MAX_RECIPE_PACK_BYTES = 1_048_576
export const MAX_RECIPE_PACK_RECIPES = 500

export type RecipePackRejected = {
  readonly _tag: 'RecipePackRejected'
  readonly reason: string
}

const rejected = (reason: string): RecipePackRejected => ({ _tag: 'RecipePackRejected', reason })

export type InstalledRecipePack = {
  readonly name: string
  readonly recipes: number
}

type AcceptedPack = InstalledRecipePack & { readonly table: RecipeTable }

type ItemSet = ReadonlySet<ItemType>

const itemsFor = (ingredient: CraftingIngredient): ItemSet => {
  switch (ingredient._tag) {
    case 'AnyOf': return new Set(ingredient.options.flatMap((option) => [...itemsFor(option)]))
    case 'ItemTag': return new Set(VANILLA_ITEM_TAG_MEMBERSHIPS.get(ingredient.tag))
    case 'Exact': return new Set([ingredient.item])
  }
}

const ingredientsOf = (recipe: Recipe): ReadonlyArray<CraftingIngredient> =>
  recipe._tag === 'Shapeless'
    ? recipe.ingredients
    : recipe.pattern.cells.filter((cell) => cell !== undefined)

const emptyTagIn = (ingredient: CraftingIngredient): string | undefined => {
  switch (ingredient._tag) {
    case 'AnyOf': return ingredient.options.map(emptyTagIn).find((tag) => tag !== undefined)
    case 'ItemTag': return itemsFor(ingredient).size === 0 ? ingredient.tag : undefined
    case 'Exact': return undefined
  }
}

const shareAnItem = (left: ItemSet, right: ItemSet): boolean => [...left].some((item) => right.has(item))

/** Whether one set of items can fill both lists, each item standing for one entry of each. */
const canPairUp = (left: ReadonlyArray<ItemSet>, right: ReadonlyArray<ItemSet>): boolean => {
  if (left.length !== right.length) return false
  const holders = new Map<number, ItemSet>()
  const place = (items: ItemSet, tried: Set<number>): boolean => right.some((candidate, index) => {
    if (tried.has(index) || !shareAnItem(items, candidate)) return false
    tried.add(index)
    const holder = holders.get(index)
    if (holder !== undefined && !place(holder, tried)) return false
    holders.set(index, items)
    return true
  })
  return left.every((items) => place(items, new Set()))
}

type RecipeFootprint = {
  readonly id: string
  readonly items: ReadonlyArray<ItemSet>
  /** Absent for a shapeless recipe. */
  readonly shape: { readonly width: number; readonly cells: ReadonlyArray<ItemSet | undefined> } | undefined
}

const footprintOf = (recipe: Recipe): RecipeFootprint => {
  if (recipe._tag === 'Shapeless') return { id: recipe.id, items: recipe.ingredients.map(itemsFor), shape: undefined }
  const cells = recipe.pattern.cells.map((cell) => cell === undefined ? undefined : itemsFor(cell))
  return { id: recipe.id, items: cells.filter((cell) => cell !== undefined), shape: { width: recipe.pattern.width, cells } }
}

/** Whether some filled grid matches both recipes, so that only one of them could be crafted from it. */
const recipesOverlap = (left: RecipeFootprint, right: RecipeFootprint): boolean => {
  if (left.shape === undefined || right.shape === undefined) return canPairUp(left.items, right.items)
  const shape = left.shape
  const others = right.shape.cells
  const width = right.shape.width
  return shape.width === width
    && shape.cells.length === others.length
    && [false, true].some((mirrored) => shape.cells.every((items, index) => {
      const column = index % width
      const other = others[mirrored ? index - column + width - column - 1 : index]
      return items === undefined || other === undefined ? items === other : shareAnItem(items, other)
    }))
}

const acceptPack = (document: unknown): Result.Result<AcceptedPack, RecipePackRejected> =>
  Result.gen(function* () {
    const decoded = yield* Result.mapError(recipeDataPackLayerFromUnknown(document), (failure) =>
      rejected(failure._tag === 'RecipeItemFailure' ? 'A recipe result is not a valid item stack.' : failure.message))
    if (decoded.entries.length > MAX_RECIPE_PACK_RECIPES) {
      return yield* Result.fail(rejected(`The pack has more than ${String(MAX_RECIPE_PACK_RECIPES)} recipes.`))
    }
    const pack = yield* mapDataPackLayer(decoded, (recipe): Result.Result<Recipe, RecipePackRejected> => {
      if (recipe._tag !== 'Shaped' && recipe._tag !== 'Shapeless') {
        return Result.fail(rejected(`${recipe.id} is not a shaped or shapeless crafting recipe.`))
      }
      const emptyTag = ingredientsOf(recipe).map(emptyTagIn).find((tag) => tag !== undefined)
      if (emptyTag !== undefined) return Result.fail(rejected(`${recipe.id} uses the item tag ${emptyTag}, which has no items.`))
      // mc-kernel limits every decoded recipe to the crafting table; its built-in
      // recipes leave a recipe that fits the player's 2x2 grid unrestricted.
      return Result.succeed({ ...recipe, tags: [] })
    })
    const vanilla = yield* Result.mapError(Result.flatMap(DataPackPriority(0), (priority) => dataPackLayer<Recipe>({
      pack: NamespacedResourceLocation('minecraft:vanilla'),
      format: pack.format,
      priority,
      entries: VANILLA_CRAFTING_RECIPES.map((recipe) => ({ id: NamespacedResourceLocation(recipe.id), value: recipe })),
    })), (failure) => rejected(failure.message))
    const registry = yield* Result.mapError(selectDataPackRegistryChecked([vanilla, pack], pack.format), ({ collisions }) =>
      rejected(`${collisions.map(({ id }) => id).join(', ')} already exists. Give the pack a priority above 0 to replace it.`))
    const table = [...registry.values()]
    const footprints = table.map(footprintOf)
    for (const added of pack.entries.map(({ value }) => footprintOf(value))) {
      const other = footprints.find((footprint) => footprint.id !== added.id && recipesOverlap(added, footprint))
      if (other !== undefined) {
        return yield* Result.fail(rejected(`${added.id} and ${other.id} can be made from the same ingredients.`))
      }
    }
    return { name: pack.pack, recipes: pack.entries.length, table }
  })

/**
 * The crafting table a session uses with `document` installed, or why the whole
 * document is refused. The document is mc-kernel's data-pack layer: `pack`,
 * `format`, `priority` and `entries`. A recipe takes the place of a built-in one
 * with the same id when the priority of the pack is above 0.
 */
export const recipeTableWithPack = (document: unknown): Result.Result<RecipeTable, RecipePackRejected> =>
  Result.map(acceptPack(document), ({ table }) => table)

const parseJson = (text: string): Result.Result<unknown, RecipePackRejected> =>
  Result.try({ try: (): unknown => JSON.parse(text), catch: () => rejected('The file is not JSON.') })

// defineFormat only rejects a blank name or a version that is not a safe integer >= 1.
const RECIPE_PACK_FORMAT: SaveFormat<unknown, unknown> = Result.getOrThrowWith(
  defineFormat({ name: RECIPE_PACK_FORMAT_NAME, version: 1, schema: Schema.Unknown }),
  (problems) => new Error(`invalid recipe pack save format: ${problems.join('; ')}`),
)

/**
 * Checks a file the player chose and keeps it for every world on this device.
 * A refused file leaves the pack that is already kept unchanged.
 */
export const installRecipePack = (
  file: Pick<Blob, 'size' | 'text'>,
): Effect.Effect<InstalledRecipePack, RecipePackRejected | StorageError | SaveDecodeError, StoragePort> => Effect.gen(function* () {
  if (file.size > MAX_RECIPE_PACK_BYTES) {
    return yield* Effect.fail(rejected(`The file is larger than ${String(MAX_RECIPE_PACK_BYTES)} bytes.`))
  }
  const text = yield* Effect.tryPromise({ try: () => file.text(), catch: () => rejected('The file could not be read.') })
  const document = yield* Effect.fromResult(parseJson(text))
  const { name, recipes } = yield* Effect.fromResult(acceptPack(document))
  yield* saveTo(RECIPE_PACK_FORMAT, RECIPE_PACK_KEY, document)
  return { name, recipes }
})

const readAcceptedPack: Effect.Effect<
  Option.Option<AcceptedPack>,
  RecipePackRejected | StorageError | SaveDecodeError,
  StoragePort
> = loadFrom(RECIPE_PACK_FORMAT, RECIPE_PACK_KEY).pipe(Effect.flatMap(Option.match({
  onNone: () => Effect.succeed(Option.none<AcceptedPack>()),
  onSome: (document) => Effect.map(Effect.fromResult(acceptPack(document)), Option.some),
})))

/** The pack on this device. It fails for a pack that sessions leave out. */
export const readInstalledRecipePack: Effect.Effect<
  Option.Option<InstalledRecipePack>,
  RecipePackRejected | StorageError | SaveDecodeError,
  StoragePort
> = Effect.map(readAcceptedPack, Option.map(({ name, recipes }) => ({ name, recipes })))

export const removeRecipePack: Effect.Effect<void, StorageError, StoragePort> =
  Effect.flatMap(StoragePort, (storage) => storage.remove(RECIPE_PACK_KEY))

export const recipePackFailureText = (failure: RecipePackRejected | StorageError | SaveDecodeError): string =>
  failure._tag === 'RecipePackRejected' ? failure.reason : 'It could not be read from this device.'

export type SessionRecipes = {
  readonly table: RecipeTable
  /** What the player is told when the kept pack is not used. */
  readonly notice: Option.Option<string>
}

/** A server crafts with its own recipes, so a session that joined one never uses the pack. */
export const loadSessionRecipes = (
  { multiplayer }: { readonly multiplayer: boolean },
): Effect.Effect<SessionRecipes, never, StoragePort> => multiplayer
  ? Effect.succeed({ table: VANILLA_CRAFTING_RECIPES, notice: Option.none() })
  : readAcceptedPack.pipe(Effect.match({
      onSuccess: (pack): SessionRecipes => ({
        table: Option.match(pack, { onNone: () => VANILLA_CRAFTING_RECIPES, onSome: ({ table }) => table }),
        notice: Option.none(),
      }),
      onFailure: (failure): SessionRecipes => ({
        table: VANILLA_CRAFTING_RECIPES,
        notice: Option.some(`The recipe pack was not used. ${recipePackFailureText(failure)}`),
      }),
    }))
