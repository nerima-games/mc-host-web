// How far is the nearest log from where a new world puts its player? usage: node probe/trees.mjs <seeds> <seconds>
import { BLOCK_TYPES, ChunkAxis, blockIdOf, chunkCoord } from '@nerima-games/mc-kernel'
import { NoiseSeed, biomeAt, blockIndex, generatedChunkSource, readBlock } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect, Option } from 'effect'

const [seeds, secs] = process.argv.slice(2).map(Number)
const logs = new Set(BLOCK_TYPES.filter((b) => b.endsWith('_log')).map((b) => Option.getOrThrow(blockIdOf(b))))
const deadline = performance.now() + secs * 1000
const nearest = []
for (let n = 0; n < seeds && performance.now() < deadline; n += 1) {
  // Spread over the 32-bit range the title screen draws a new seed from.
  const seed = Math.imul(n + 1, 0x9e3779b1) >>> 0
  const source = generatedChunkSource(NoiseSeed(seed))
  const seen = new Map()
  const chunkOf = async (cx, cz) => {
    const key = `${cx},${cz}`
    if (!seen.has(key)) seen.set(key, await Effect.runPromise(source(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))))
    return seen.get(key)
  }
  const world = await Effect.runPromise(makeGeneratedWorld({ seed, chunkSource: source, dimension: 'overworld' }))
  const { feetPosition: feet } = await Effect.runPromise(world.player.pose)
  const [pcx, pcz] = [Math.floor(feet.x / 16), Math.floor(feet.z / 16)]
  let best = Infinity
  let rise = null
  for (let ring = 0; ring <= 8 && best > (ring - 1) * 16; ring += 1) {
    for (let cx = pcx - ring; cx <= pcx + ring; cx += 1) {
      for (let cz = pcz - ring; cz <= pcz + ring; cz += 1) {
        if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) !== ring) continue
        const chunk = await chunkOf(cx, cz)
        for (let lx = 0; lx < 16; lx += 1) {
          for (let lz = 0; lz < 16; lz += 1) {
            const d = Math.hypot(cx * 16 + lx + 0.5 - feet.x, cz * 16 + lz + 0.5 - feet.z)
            if (d >= best) continue
            for (let y = Math.max(1, Math.floor(feet.y) - 20); y < Math.min(255, feet.y + 40); y += 1) {
              if (!logs.has(readBlock(chunk.blocks, blockIndex(lx, y, lz)))) continue
              best = d
              rise = y - feet.y
              break
            }
          }
        }
      }
    }
  }
  const biome = String(biomeAt(await chunkOf(pcx, pcz), Math.floor(feet.x) - pcx * 16, Math.floor(feet.z) - pcz * 16))
  nearest.push(best)
  console.log(JSON.stringify({ seed, biome, spawn: [feet.x, feet.y, feet.z], log: best === Infinity ? null : Number(best.toFixed(1)), rise }))
}
nearest.sort((a, b) => a - b)
const at = (p) => String(nearest[Math.min(nearest.length - 1, Math.floor(p * nearest.length))])
const within = (d) => nearest.filter((x) => x <= d).length
console.log('summary', JSON.stringify({ seeds: nearest.length, median: at(0.5), p75: at(0.75), p90: at(0.9), none: nearest.filter((x) => x === Infinity).length, within16: within(16), within32: within(32), within64: within(64), within100: within(100) }))
