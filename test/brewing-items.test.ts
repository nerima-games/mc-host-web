import { describe, expect, it } from '@effect/vitest'
import { BREWING_INGREDIENTS, POTION_TYPES, potionItem } from '@nerima-games/mx-gameplay'

import { brewingBottleFromItem, brewingIngredientFromItem } from '../apps/web/entrypoints/host-workstations'

describe('brewing stand items', () => {
  it.each(BREWING_INGREDIENTS)('takes %s as an ingredient', (item) => {
    expect(brewingIngredientFromItem(item)).toBe(item)
  })

  it.each(POTION_TYPES)('takes the %s potion back as a bottle', (potion) => {
    expect(brewingBottleFromItem(potionItem[potion])).toEqual({ potion })
  })
})
