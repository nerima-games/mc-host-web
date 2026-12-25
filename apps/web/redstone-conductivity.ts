import { blockTypeOfId, capabilityOfBlockId, propertyOfBlockId, type BlockId, type BlockType } from '@nerima-games/mc-kernel'
import { Result } from 'effect'

// Opaque full cubes that do not conduct in vanilla (https://minecraft.wiki/w/Conductivity).
// The second row is not on that list; vanilla does not give these a full cube.
const NON_CONDUCTIVE_CUBES: ReadonlySet<BlockType | undefined> = new Set<BlockType>([
  'redstone_block', 'glowstone', 'observer', 'piston', 'sticky_piston', 'hopper', 'tnt',
  'piston_head', 'comparator', 'chest', 'anvil', 'cauldron', 'water_cauldron', 'amethyst_cluster',
])

/** Whether a powered block of this kind passes its signal on to its neighbours. */
export const isRedstoneConductor = (block: BlockId): boolean =>
  Result.getOrThrow(propertyOfBlockId(block, 'opacity')) === 'opaque'
  && Result.getOrThrow(propertyOfBlockId(block, 'collisionShape')) === 'full'
  && Result.getOrThrow(capabilityOfBlockId(block, 'suffocates'))
  && !NON_CONDUCTIVE_CUBES.has(Result.getOrThrow(blockTypeOfId(block)))
