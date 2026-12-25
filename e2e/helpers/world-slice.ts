/** Draws a vertical cut of the columns returned by `world.chunks`. */
import type { ObservedColumn } from '../../apps/web/qa-world-observation'
import { cellsOf } from './world-columns'

export type SliceBounds = {
  readonly z: number
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

/**
 * One string per layer, the highest first, with one character per block from
 * `minX` to `maxX`. A block missing from `legend` draws as `.`.
 */
export const sliceOf = (
  columns: ReadonlyArray<ObservedColumn>,
  legend: Readonly<Record<string, string>>,
  { z, minX, maxX, minY, maxY }: SliceBounds,
): string[] => {
  const cut = Array.from({ length: maxX - minX + 1 }, (_, index) => {
    const column = columns.find((candidate) => candidate.x === minX + index && candidate.z === z)
    if (column === undefined) throw new Error(`column ${String(minX + index)},${String(z)} is not loaded`)
    return cellsOf(column)
  })
  return Array.from({ length: maxY - minY + 1 }, (_, index) =>
    cut.map((cells) => legend[cells[maxY - index] ?? 'air'] ?? '.').join(''))
}
