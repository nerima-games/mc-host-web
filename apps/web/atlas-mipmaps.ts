export type AtlasLevel = Readonly<{ data: Uint8Array<ArrayBuffer>; width: number; height: number }>

// mc-render lays each 16px tile in a 48px cell with a 16px gutter of its own
// edge pixels. Up to 32px per texel, every texel a tile samples stays inside its
// cell; from 64px on it averages in the neighbouring tile.
const LAST_MIP_LEVEL = 5
const RGBA = 4
const ALPHA = 3

// Transparent texels carry no color of their own, so each texel counts by its alpha.
const halve = ({ data, width, height }: AtlasLevel): AtlasLevel => {
  const next = { data: new Uint8Array((width / 2) * (height / 2) * RGBA), width: width / 2, height: height / 2 }
  for (let y = 0; y < next.height; y += 1) {
    for (let x = 0; x < next.width; x += 1) {
      const a = (y * 2 * width + x * 2) * RGBA
      const b = a + RGBA
      const c = a + width * RGBA
      const d = c + RGBA
      const alphaA = data[a + ALPHA]!
      const alphaB = data[b + ALPHA]!
      const alphaC = data[c + ALPHA]!
      const alphaD = data[d + ALPHA]!
      const alpha = alphaA + alphaB + alphaC + alphaD
      const target = (y * next.width + x) * RGBA
      next.data[target + ALPHA] = Math.round(alpha / 4)
      if (alpha === 0) continue
      for (let channel = 0; channel < ALPHA; channel += 1) {
        next.data[target + channel] = Math.round((
          data[a + channel]! * alphaA + data[b + channel]! * alphaB + data[c + channel]! * alphaC + data[d + channel]! * alphaD
        ) / alpha)
      }
    }
  }
  return next
}

/** The base level followed by the smaller levels that keep every tile's colors its own. */
export const atlasMipLevels = (base: AtlasLevel): Array<AtlasLevel> => {
  const levels = [base]
  while (levels.length <= LAST_MIP_LEVEL) levels.push(halve(levels.at(-1)!))
  return levels
}
