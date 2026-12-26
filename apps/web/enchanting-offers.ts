import { RandomSeed } from '@nerima-games/mc-kernel'
import { itemEnchantabilityOf } from '@nerima-games/mc-sim'
import {
  EnchantmentTableShelfCountSchema,
  enchantmentOffers,
  generateEnchantmentTableOffersForItem,
  type EnchantedItem,
} from '@nerima-games/mx-gameplay'
import { Result, Schema } from 'effect'

/** The host counts no bookshelves yet: every table works as a full one. */
export const TABLE_BOOKSHELVES = 15
const SHELF_COUNT = Schema.decodeUnknownSync(EnchantmentTableShelfCountSchema)(TABLE_BOOKSHELVES)

type RolledEnchantment = { readonly id: string; readonly level: number }

export type TableOffer = {
  readonly enchantments: readonly [RolledEnchantment, ...ReadonlyArray<RolledEnchantment>]
  readonly requiredPlayerLevel: number
  readonly lapisCost: 1 | 2 | 3
  /** The offer as `applyEnchantmentOffer` compares it with its own roll. */
  readonly rolled: unknown
}

/** One entry per button of the table; `undefined` where the table offers nothing. */
export type TableOffers = readonly [TableOffer | undefined, TableOffer | undefined, TableOffer | undefined]

type LegacyOffer = Result.Result.Success<ReturnType<typeof enchantmentOffers>>[number]
type ItemOffer = Result.Result.Success<ReturnType<typeof generateEnchantmentTableOffersForItem>>[number]

const legacyOffer = (offer: LegacyOffer): TableOffer => ({
  enchantments: [offer.enchantment],
  requiredPlayerLevel: offer.requiredPlayerLevel,
  lapisCost: offer.lapisCost,
  rolled: offer,
})

const itemOffer = (offer: ItemOffer): TableOffer | undefined => {
  const [first, ...rest] = offer?.enchantments ?? []
  return offer === undefined || first === undefined ? undefined : {
    enchantments: [first, ...rest],
    requiredPlayerLevel: Math.max(offer.levelCost, offer.lapisCost),
    lapisCost: offer.lapisCost,
    rolled: offer,
  }
}

/**
 * What the table offers for the selected item. The offers follow the item only
 * in single player, because mc-server rolls the item-blind offers again to check
 * a request. mc-sim also has no enchantability for some items, shields and
 * elytra among them, and would never offer those anything.
 */
export const enchantingTableOffers = ({ seed, item, multiplayer }: {
  readonly seed: number
  readonly item: EnchantedItem | null
  readonly multiplayer: boolean
}): Result.Result<TableOffers, { readonly _tag: string }> =>
  multiplayer || item === null || itemEnchantabilityOf(item.item) === 0
    ? Result.map(enchantmentOffers(seed, TABLE_BOOKSHELVES), ([first, second, third]): TableOffers =>
      [legacyOffer(first), legacyOffer(second), legacyOffer(third)])
    : RandomSeed.result(seed).pipe(
      Result.flatMap((valid) => generateEnchantmentTableOffersForItem(item.item, valid, SHELF_COUNT)),
      Result.map(([first, second, third]): TableOffers => [itemOffer(first), itemOffer(second), itemOffer(third)]),
    )

export const appliedEnchantmentsText = ({ enchantments }: Pick<TableOffer, 'enchantments'>): string =>
  `Applied ${enchantments.map(({ id }) => id).join(', ')}`
