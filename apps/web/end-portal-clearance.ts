import { BlockAxis, blockPosition, type BlockPosition } from '@nerima-games/mc-kernel'

export const endPortalClearance = (): ReadonlyArray<BlockPosition> => {
  const cells: Array<BlockPosition> = []
  for (let x = -2; x <= 2; x += 1) {
    for (let z = -2; z <= 3; z += 1) {
      for (let y = 65; y <= 76; y += 1) {
        cells.push(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
      }
    }
  }
  return cells
}
