export type AtlasLevel = Readonly<{ data: Uint8Array<ArrayBuffer>; width: number; height: number }>

// mc-render lays each 16px tile in a 48px cell with a 16px gutter of its own
// edge pixels. Up to 32px per texel, every texel a tile samples stays inside its
// cell; from 64px on it averages in the neighbouring tile.
const LAST_MIP_LEVEL = 5
const RGBA = 4

const halve = ({ data, width, height }: AtlasLevel): AtlasLevel => {
  const next = { data: new Uint8Array((width / 2) * (height / 2) * RGBA), width: width / 2, height: height / 2 }
  for (let index = 0; index < next.data.length; index += 1) {
    const pixel = Math.floor(index / RGBA)
    const x = (pixel % next.width) * 2
    const y = Math.floor(pixel / next.width) * 2
    const source = (y * width + x) * RGBA + (index % RGBA)
    next.data[index] = Math.round(
      (data[source]! + data[source + RGBA]! + data[source + width * RGBA]! + data[source + width * RGBA + RGBA]!) / 4,
    )
  }
  return next
}

/** The base level followed by the smaller levels that keep every tile's colors its own. */
export const atlasMipLevels = (base: AtlasLevel): Array<AtlasLevel> => {
  const levels = [base]
  while (levels.length <= LAST_MIP_LEVEL) levels.push(halve(levels.at(-1)!))
  return levels
}
