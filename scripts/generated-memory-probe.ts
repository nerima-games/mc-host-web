import { Effect } from 'effect'
import { ChunkAxis, chunkCoord } from '@nerima-games/mc-kernel'
import { ChunkCapacity, generatedChunkSource, makeChunkStore, NoiseSeed, type ChunkWithBlockStates } from '@nerima-games/mc-worldgen'
import { createChunkArchive } from '../apps/web/chunk-archive'

if (global.gc === undefined) throw new Error('Run with --expose-gc')
const gc = global.gc
const store = await Effect.runPromise(makeChunkStore(generatedChunkSource(NoiseSeed(12345)), ChunkCapacity(121)))
const chunks: Array<ChunkWithBlockStates> = []
for (let x = -5; x <= 5; x += 1) {
  for (let z = -5; z <= 5; z += 1) {
    const coord = chunkCoord(ChunkAxis(x), ChunkAxis(z))
    await Effect.runPromise(store.load(coord))
    const snapshot = await Effect.runPromise(store.snapshot(coord))
    if (snapshot === undefined) throw new Error('Generated chunk was not resident')
    chunks.push(snapshot)
  }
}
if (chunks.length !== 121) throw new Error('Expected 121 chunks')
const samples = []
for (let trial = 0; trial < 3; trial += 1) {
  gc()
  const before = process.memoryUsage()
  let archive: ReturnType<typeof createChunkArchive> | undefined = createChunkArchive()
  for (const chunk of chunks) archive.noteGenerated('overworld', chunk)
  gc()
  const after = process.memoryUsage()
  archive.put("overworld", chunks[0]!)
  if (archive.capture()[0]?.generated !== true) throw new Error("Generated marker was not retained")
  samples.push({ trial, heapBytes: after.heapUsed - before.heapUsed, arrayBufferBytes: after.arrayBuffers - before.arrayBuffers })
  archive = undefined
}
console.log(JSON.stringify({ count: chunks.length, seed: 12345, samples }))
