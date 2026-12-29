import { craftGrid, RecipeGridDimension, VANILLA_CRAFTING_RECIPES, type ItemType } from '@nerima-games/mc-kernel'
import { InMemoryStorageLayer, defineFormat, saveTo } from '@nerima-games/mc-save'
import { matchRecipe } from '@nerima-games/mc-sim'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result, Schema } from 'effect'

import {
  installRecipePack,
  loadSessionRecipes,
  MAX_RECIPE_PACK_BYTES,
  MAX_RECIPE_PACK_RECIPES,
  RECIPE_PACK_FORMAT_NAME,
  RECIPE_PACK_KEY,
  readInstalledRecipePack,
  recipeTableWithPack,
  removeRecipePack,
} from '../apps/web/recipe-packs'

const shaped = (pattern: ReadonlyArray<string>, key: Readonly<Record<string, string | ReadonlyArray<string>>>, id: string) =>
  ({ type: 'minecraft:crafting_shaped', pattern, key, result: { id } })

const shapeless = (ingredients: ReadonlyArray<string | ReadonlyArray<string>>, id: string) =>
  ({ type: 'minecraft:crafting_shapeless', ingredients, result: { id } })

const DIRT_DIAMOND = { id: 'demo:dirt_diamond', value: shaped(['DD', 'DD'], { D: 'minecraft:dirt' }, 'minecraft:diamond') }

const packOf = (entries: ReadonlyArray<unknown>, priority = 0) => ({ pack: 'demo:pack', format: 107.1, priority, entries })

const rejectionOf = (document: unknown): string | undefined => {
  const result = recipeTableWithPack(document)
  return Result.isFailure(result) ? result.failure.reason : undefined
}

const craftedFrom = (document: unknown, ...items: ReadonlyArray<ItemType>) => {
  const match = matchRecipe(Result.getOrThrow(recipeTableWithPack(document)), Result.getOrThrow(craftGrid(RecipeGridDimension(2), RecipeGridDimension(2), items)))
  return match._tag === 'Match' ? match.output.item : undefined
}

const file = (text: string, size = text.length) => ({ size, text: () => Promise.resolve(text) })

describe('recipe pack', () => {
  it('adds its recipes to the built-in ones and crafts them in the 2x2 grid', () => {
    const table = Result.getOrThrow(recipeTableWithPack(packOf([DIRT_DIAMOND])))
    expect(table.slice(0, -1)).toEqual(VANILLA_CRAFTING_RECIPES)
    expect(craftedFrom(packOf([DIRT_DIAMOND]), 'dirt', 'dirt', 'dirt', 'dirt')).toBe('diamond')
  })

  it('replaces a built-in recipe only with a priority above 0', () => {
    const stick = { id: 'minecraft:stick', value: shaped(['D', 'D'], { D: 'minecraft:dirt' }, 'minecraft:stick') }
    expect(rejectionOf(packOf([stick]))).toBe(
      'minecraft:stick already exists. Give the pack a priority above 0 to replace it.',
    )
    const table = Result.getOrThrow(recipeTableWithPack(packOf([stick], 1)))
    expect(table).toHaveLength(VANILLA_CRAFTING_RECIPES.length)
    expect(table.filter(({ id }) => id === 'minecraft:stick')).toMatchObject([{ pattern: { cells: [{ item: 'dirt' }, { item: 'dirt' }] } }])
  })

  it.each([
    ['a document that is not a pack', {}, /pack, format, priority, and entries/],
    ['an unknown item', packOf([DIRT_DIAMOND, { id: 'demo:x', value: shaped(['A'], { A: 'minecraft:nope' }, 'minecraft:stick') }]), /Unknown recipe item/],
    ['a repeated id', packOf([DIRT_DIAMOND, DIRT_DIAMOND]), /duplicated: demo:dirt_diamond$/],
    ['a furnace recipe', packOf([DIRT_DIAMOND, { id: 'demo:smelt', value: { type: 'minecraft:smelting', ingredient: 'minecraft:dirt', result: { id: 'minecraft:diamond' }, experience: 1, cookingtime: 200 } }]), /^demo:smelt is not a shaped or shapeless crafting recipe\.$/],
    ['an unknown tag', packOf([DIRT_DIAMOND, { id: 'demo:tag', value: shaped(['A'], { A: '#minecraft:no_such_tag' }, 'minecraft:stick') }]), /^demo:tag uses the item tag #minecraft:no_such_tag, which has no items\.$/],
    ['a tag without items', packOf([DIRT_DIAMOND, { id: 'demo:tag', value: shaped(['A'], { A: '#minecraft:planks' }, 'minecraft:stick') }]), /^demo:tag uses the item tag #minecraft:planks, which has no items\.$/],
    ['the shape of a built-in recipe', packOf([DIRT_DIAMOND, { id: 'demo:stick', value: shaped(['P', 'P'], { P: 'minecraft:oak_planks' }, 'minecraft:diamond') }]), /^demo:stick and minecraft:stick can be made from the same ingredients\.$/],
    ['an alternative that makes a built-in recipe', packOf([DIRT_DIAMOND, { id: 'demo:any', value: shaped(['A', 'A'], { A: ['minecraft:dirt', 'minecraft:oak_planks'] }, 'minecraft:diamond') }]), /^demo:any and minecraft:stick can be made from the same ingredients\.$/],
    ['a shapeless recipe that fills a built-in shape', packOf([DIRT_DIAMOND, { id: 'demo:four', value: shapeless(Array.from({ length: 4 }, () => 'minecraft:oak_planks'), 'minecraft:diamond') }]), /^demo:four and minecraft:crafting-table can be made from the same ingredients\.$/],
    ['a mirrored shape that makes another recipe', packOf([
      { id: 'demo:c', value: shaped(['ED'], { D: 'minecraft:diamond', E: 'minecraft:emerald' }, 'minecraft:stick') },
      { id: 'demo:d', value: shaped(['DE'], { D: 'minecraft:diamond', E: 'minecraft:emerald' }, 'minecraft:diamond') },
    ]), /^demo:c and demo:d can be made from the same ingredients\.$/],
    ['a mirrored shape with empty cells', packOf([
      { id: 'demo:c', value: shaped(['E ', ' D'], { D: 'minecraft:diamond', E: 'minecraft:emerald' }, 'minecraft:stick') },
      { id: 'demo:d', value: shaped([' E', 'D '], { D: 'minecraft:diamond', E: 'minecraft:emerald' }, 'minecraft:diamond') },
    ]), /^demo:c and demo:d can be made from the same ingredients\.$/],
    ['two of its own recipes that share a filled grid', packOf([
      { id: 'demo:a', value: shapeless([['minecraft:dirt', 'minecraft:sand'], 'minecraft:diamond'], 'minecraft:stick') },
      { id: 'demo:b', value: shapeless([['minecraft:diamond', 'minecraft:emerald'], 'minecraft:sand'], 'minecraft:stick') },
    ]), /^demo:a and demo:b can be made from the same ingredients\.$/],
    ['too many recipes', packOf(Array.from({ length: MAX_RECIPE_PACK_RECIPES + 1 }, (_, index) => ({ ...DIRT_DIAMOND, id: `demo:r${String(index)}` }))), /^The pack has more than 500 recipes\.$/],
  ])('is refused as a whole for %s', (_name, document, reason) => {
    expect(rejectionOf(document)).toMatch(reason)
  })

  it('keeps recipes that no filled grid could confuse', () => {
    const document = packOf([
      { id: 'demo:a', value: shapeless([['minecraft:dirt', 'minecraft:sand'], ['minecraft:dirt', 'minecraft:sand']], 'minecraft:stick') },
      { id: 'demo:b', value: shapeless(['minecraft:dirt', 'minecraft:emerald'], 'minecraft:diamond') },
      { id: 'demo:c', value: shaped(['ED'], { D: 'minecraft:diamond', E: 'minecraft:emerald' }, 'minecraft:stick') },
      { id: 'demo:d', value: shaped(['DD'], { D: 'minecraft:diamond' }, 'minecraft:diamond') },
    ])
    expect(rejectionOf(document)).toBeUndefined()
    expect(craftedFrom(document, 'dirt', 'emerald')).toBe('diamond')
    expect(craftedFrom(document, 'emerald', 'diamond')).toBe('stick')
    expect(craftedFrom(document, 'diamond', 'diamond')).toBe('diamond')
  })
})

describe('installed recipe pack', () => {
  const session = loadSessionRecipes({ multiplayer: false })

  it.effect('starts with the built-in recipes when nothing is installed', () => Effect.gen(function* () {
    expect(yield* session).toEqual({ table: VANILLA_CRAFTING_RECIPES, notice: Option.none() })
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('is used by the next session, but not by one that joined a server', () => Effect.gen(function* () {
    yield* installRecipePack(file(JSON.stringify(packOf([DIRT_DIAMOND]))))
    const { table, notice } = yield* session
    expect(table.map(({ id }) => id)).toContain('demo:dirt_diamond')
    expect(notice).toEqual(Option.none())
    expect((yield* loadSessionRecipes({ multiplayer: true })).table).toBe(VANILLA_CRAFTING_RECIPES)
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('is named with its own recipes until it is removed', () => Effect.gen(function* () {
    const pack = { name: 'demo:pack', recipes: 1 }
    expect(yield* readInstalledRecipePack).toEqual(Option.none())
    expect(yield* installRecipePack(file(JSON.stringify(packOf([DIRT_DIAMOND]))))).toEqual(pack)
    expect(yield* readInstalledRecipePack).toEqual(Option.some(pack))
    yield* removeRecipePack
    expect(yield* readInstalledRecipePack).toEqual(Option.none())
    expect((yield* session).table).toBe(VANILLA_CRAFTING_RECIPES)
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('stays when a later file is refused', () => Effect.gen(function* () {
    yield* installRecipePack(file(JSON.stringify(packOf([DIRT_DIAMOND]))))
    for (const [refused, reason] of [
      [file('{'), 'The file is not JSON.'],
      [file('{}'), 'Data-pack layer must contain exactly pack, format, priority, and entries'],
      [file('{}', MAX_RECIPE_PACK_BYTES + 1), 'The file is larger than 1048576 bytes.'],
      [{ size: 1, text: () => Promise.reject(new Error('gone')) }, 'The file could not be read.'],
    ] as const) {
      expect(yield* Effect.flip(installRecipePack(refused))).toEqual({ _tag: 'RecipePackRejected', reason })
    }
    expect((yield* session).table.map(({ id }) => id)).toContain('demo:dirt_diamond')
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('is left out with a notice when it no longer passes the check', () => Effect.gen(function* () {
    const format = Result.getOrThrow(defineFormat({ name: RECIPE_PACK_FORMAT_NAME, version: 1, schema: Schema.Unknown }))
    yield* saveTo(format, RECIPE_PACK_KEY, {})
    expect(yield* session).toEqual({
      table: VANILLA_CRAFTING_RECIPES,
      notice: Option.some('The recipe pack was not used. Data-pack layer must contain exactly pack, format, priority, and entries'),
    })
    expect(yield* Effect.flip(readInstalledRecipePack)).toMatchObject({ _tag: 'RecipePackRejected' })
    yield* removeRecipePack
    expect((yield* session).notice).toEqual(Option.none())
  }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('is left out with a notice when a newer build kept it', () => Effect.gen(function* () {
    const format = Result.getOrThrow(defineFormat({ name: RECIPE_PACK_FORMAT_NAME, version: 2, schema: Schema.Unknown }))
    yield* saveTo(format, RECIPE_PACK_KEY, packOf([DIRT_DIAMOND]))
    expect((yield* session).notice).toEqual(Option.some('The recipe pack was not used. It could not be read from this device.'))
  }).pipe(Effect.provide(InMemoryStorageLayer)))
})
