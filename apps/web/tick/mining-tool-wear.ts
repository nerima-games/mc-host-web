import { itemDurabilityDefinitionFor, propertyOfBlockId, type BlockId } from '@nerima-games/mc-kernel'
import type { ItemStack } from '@nerima-games/mc-sim'
import { Result } from 'effect'

const SWORD_MINING_WEAR = 2
const TOOL_MINING_WEAR = 1

/** The durability one mined block costs the held item; a block that breaks at once costs none. */
export const miningWearOf = (item: ItemStack['item'], block: BlockId): number => {
  if (itemDurabilityDefinitionFor(item) === undefined) return 0
  if (Result.getOrThrow(propertyOfBlockId(block, 'hardness')) === 0) return 0
  if (item.endsWith('_sword')) return SWORD_MINING_WEAR
  return item === 'shears' || /_(?:pickaxe|axe|shovel|hoe)$/u.test(item) ? TOOL_MINING_WEAR : 0
}
