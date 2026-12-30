import { RandomSeed } from '@nerima-games/mc-kernel'
import {
  EnchantmentTableShelfCountSchema,
  generateEnchantmentTableOffersForItem,
  type EnchantedItem,
} from '@nerima-games/mx-gameplay'
import { Result, Schema } from 'effect'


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

type ItemOffer = Result.Result.Success<ReturnType<typeof generateEnchantmentTableOffersForItem>>[number]

const itemOffer = (offer: ItemOffer): TableOffer | undefined => {
  const [first, ...rest] = offer?.enchantments ?? []
  return offer === undefined || first === undefined ? undefined : {
    enchantments: [first, ...rest],
    requiredPlayerLevel: Math.max(offer.levelCost, offer.lapisCost),
    lapisCost: offer.lapisCost,
    rolled: offer,
  }
}

export const enchantingTableOffers = ({ seed, item, bookshelfCount }: {
  readonly seed: number
  readonly item: EnchantedItem | null
  readonly bookshelfCount: number
}): Result.Result<TableOffers, { readonly _tag: string }> =>
  item === null ? Result.succeed([undefined, undefined, undefined])
    : RandomSeed.result(seed).pipe(
      Result.flatMap((valid) => Result.flatMap(Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(bookshelfCount),
        (count) => generateEnchantmentTableOffersForItem(item.item, valid, count))),
      Result.map(([first, second, third]): TableOffers => [itemOffer(first), itemOffer(second), itemOffer(third)]),
    )

export const appliedEnchantmentsText = ({ enchantments }: Pick<TableOffer, 'enchantments'>): string =>
  `Applied ${enchantments.map(({ id }) => id).join(', ')}`
