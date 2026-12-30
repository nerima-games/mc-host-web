import { BlockAxis, blockIdOf, blockPosition, type BlockId, type BlockPosition } from '@nerima-games/mc-kernel'
import { countEnchantmentTableBookshelves } from '@nerima-games/mc-sim'
import { Option, Result } from 'effect'

const TABLE = Option.getOrThrow(blockIdOf('enchanting_table'))
const key = ({ x, y, z }: BlockPosition): string => `${x},${y},${z}`

export const countHostBookshelves = (
  tablePosition: BlockPosition,
  read: (position: BlockPosition) => BlockId | undefined,
): number | undefined => {
  if (read(tablePosition) !== TABLE) return undefined
  const cells = new Map<string, BlockId>()
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== 2) continue
      for (let dy = 0; dy <= 1; dy += 1) {
        for (const [x, z] of [[dx, dz], [Math.trunc(dx / 2), Math.trunc(dz / 2)]] as const) {
          const pos = blockPosition(BlockAxis(tablePosition.x + x), BlockAxis(tablePosition.y + dy), BlockAxis(tablePosition.z + z))
          const block = read(pos)
          if (block === undefined) return undefined
          cells.set(key(pos), block)
        }
      }
    }
  }
  const result = countEnchantmentTableBookshelves({ tablePosition, blockIdAt: (pos) => Option.getOrThrow(Option.fromNullishOr(cells.get(key(pos)))) })
  return Result.isSuccess(result) ? result.success : undefined
}
