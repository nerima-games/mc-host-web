/** Pure readings of the columns returned by `world.chunks`. */
import type { ObservedColumn } from '../../apps/web/qa-world-observation'

const WATER_PLANTS = new Set(['water', 'kelp', 'seagrass'])
const TERRAIN = new Set(['bedrock', 'deepslate', 'stone', 'dirt', 'grass_block', 'sand', 'gravel'])

export const cellsOf = (column: ObservedColumn): string[] =>
  column.runs.flatMap(([block, height]) => Array<string>(height).fill(block))

export const blockNamesOf = (columns: ReadonlyArray<ObservedColumn>): Set<string> =>
  new Set(columns.flatMap(({ runs }) => runs.map(([block]) => block)))

/** Height of the highest natural terrain block, ignoring water, ice, trees and plants. */
const groundOf = (cells: ReadonlyArray<string>): number => cells.findLastIndex((block) => TERRAIN.has(block))

/** Fewest solid blocks directly under the water of any wet column. */
export const thinnestWaterFloor = (columns: ReadonlyArray<ObservedColumn>): number =>
  Math.min(...columns.map(cellsOf).filter((cells) => cells.includes('water')).map((cells) => {
    const floor = cells.findIndex((block) => WATER_PLANTS.has(block))
    return floor - 1 - cells.lastIndexOf('air', floor)
  }))

/** Heights above the water surface of the dry columns that border water. */
export const shoreHeights = (columns: ReadonlyArray<ObservedColumn>): number[] => {
  const byPosition = new Map(columns.map((column) => [`${column.x},${column.z}`, cellsOf(column)]))
  return columns.flatMap(({ x, z }) => {
    const cells = byPosition.get(`${x},${z}`)!
    if (cells.includes('water')) return []
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([dx, dz]) => {
      const neighbour = byPosition.get(`${x + dx!},${z + dz!}`)
      return neighbour?.includes('water') === true ? [groundOf(cells) - neighbour.lastIndexOf('water')] : []
    })
  })
}

/** Columns with `block` at least `depth` blocks under the ground. */
export const buriedColumns = (columns: ReadonlyArray<ObservedColumn>, block: string, depth: number): number =>
  columns.map(cellsOf).filter((cells) => cells.slice(1, groundOf(cells) - depth).includes(block)).length

/** Columns cut at least `drop` blocks below the ground `reach` blocks away on both sides. */
export const ravineColumns = (columns: ReadonlyArray<ObservedColumn>, reach: number, drop: number): number => {
  const ground = new Map(columns.map((column) => [`${column.x},${column.z}`, groundOf(cellsOf(column))]))
  const walled = (x: number, z: number, dx: number, dz: number): boolean => {
    const one = ground.get(`${x - dx},${z - dz}`)
    const other = ground.get(`${x + dx},${z + dz}`)
    return one !== undefined && other !== undefined && Math.min(one, other) - ground.get(`${x},${z}`)! >= drop
  }
  return columns.filter(({ x, z }) => walled(x, z, reach, 0) || walled(x, z, 0, reach)).length
}

export type AquaticSurvey = {
  readonly columns: number
  readonly kelp: number
  readonly seagrass: number
  readonly tallestKelp: number
  /** Kelp stalks without two water blocks above their top. */
  readonly exposedKelp: number
}

export const surveyAquaticPlants = (columns: ReadonlyArray<ObservedColumn>): AquaticSurvey => {
  const cells = columns.map(cellsOf)
  const stalks = cells.filter((column) => column.includes('kelp'))
  return {
    columns: columns.length,
    kelp: stalks.length,
    seagrass: cells.filter((column) => column.includes('seagrass')).length,
    tallestKelp: Math.max(0, ...stalks.map((column) => column.filter((block) => block === 'kelp').length)),
    exposedKelp: stalks.filter((column) => {
      const top = column.lastIndexOf('kelp')
      return column[top + 1] !== 'water' || column[top + 2] !== 'water'
    }).length,
  }
}
