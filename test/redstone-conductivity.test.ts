import { BLOCK_IDS, blockTypeOfId } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { isRedstoneConductor } from '../apps/web/redstone-conductivity'

// The whole list, so that a kernel upgrade which reclassifies a block is noticed.
const CONDUCTORS = `
  bedrock stone dirt grass_block sand snow gravel oak_log oak_planks cobblestone granite diorite andesite
  deepslate obsidian smooth_basalt calcite amethyst_block sandstone prismarine soul_sand coal_ore iron_ore
  gold_ore diamond_ore redstone_ore lapis_ore emerald_ore deepslate_coal_ore deepslate_iron_ore
  deepslate_gold_ore deepslate_diamond_ore deepslate_redstone_ore deepslate_lapis_ore deepslate_emerald_ore
  coal_block iron_block gold_block diamond_block lapis_block emerald_block redstone_lamp redstone_lamp_lit
  dispenser end_stone end_stone_bricks purpur_block purpur_pillar crafting_table furnace nether_brick
  netherrack soul_soil dropper copper_ore deepslate_copper_ore bookshelf copper_block smoker
  blast_furnace spruce_log jungle_log acacia_log
`.trim().split(/\s+/)

describe('redstone conductivity', () => {
  it('lists exactly the blocks that conduct', () => {
    const conductors = BLOCK_IDS.filter(isRedstoneConductor).map((id) => Result.getOrThrow(blockTypeOfId(id)))

    expect(conductors).toEqual(CONDUCTORS)
  })
})
