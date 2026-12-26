import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2]
if (!root) throw new Error('Expected checkout directory')

const replaceOnce = (path, before, after) => {
  const file = join(root, path)
  const source = readFileSync(file, 'utf8')
  if (source.split(before).length !== 2) throw new Error(`Expected exactly one match in ${path}`)
  writeFileSync(file, source.replace(before, after))
}

replaceOnce('apps/web/chunk-streaming.ts',
  '      let streamed = 0\n      let dropped = 0',
  '      const probeStreamStarted = performance.now()\n      let streamed = 0\n      let dropped = 0')
replaceOnce('apps/web/chunk-streaming.ts',
  '      }).pipe(Effect.onExit((exit) => Effect.sync(() => {',
  "      }).pipe(Effect.onExit((exit) => Effect.sync(() => {\n        performance.measure(`probe:stream:${String(streamed)}:${String(dropped)}`, { start: probeStreamStarted, end: performance.now() })")
replaceOnce('apps/web/chunk-streaming.ts',
  '          yield* dependencies.loadChunk(context, chunkCoord(chunk.cx, chunk.cz))',
  "          const probeColumnStarted = performance.now()\n          yield* dependencies.loadChunk(context, chunkCoord(chunk.cx, chunk.cz))\n          performance.measure('probe:column:' + String(chunk.cx) + ',' + String(chunk.cz), { start: probeColumnStarted, end: performance.now() })")
replaceOnce('apps/web/entrypoints/host-render.ts',
  '  attachChunkStoreRenderer,',
  '  attachChunkStoreRenderer,\n  attachWorldRenderer,\n  blockNameFromKernel,\n  makeChunkStoreMesher,\n  quadTileForLookup,')
replaceOnce('apps/web/entrypoints/host-render.ts', `    const renderAttachment = yield* attachChunkStoreRenderer(
      worldRenderer,
      budgeted.store,
      {
        colorForChunk: lighting.colorForChunk,
        observeUploads,
        partialRemesh: true,
        renderDistance: levelOfDetailDistance(levelOfDetail.renderDistance()),
        cameraChunk: levelOfDetail.cameraChunk,
      },
    )`, `    const mesher = makeChunkStoreMesher(budgeted.store, undefined, {
      partialRemesh: true,
      renderDistance: levelOfDetailDistance(levelOfDetail.renderDistance()),
      cameraChunk: levelOfDetail.cameraChunk,
    })
    const observedMesher = Object.assign((coord: Parameters<typeof mesher>[0]) => Effect.suspend(() => {
      const started = performance.now()
      return mesher(coord).pipe(Effect.tap((mesh) => Effect.sync(() => {
        if (mesh !== undefined) performance.measure(
          'probe:mesh:' + String(coord.cx) + ',' + String(coord.cz) + ':' + mesh.info.remesh.kind,
          { start: started, end: performance.now() },
        )
      })))
    }), mesher)
    const renderAttachment = yield* attachWorldRenderer(worldRenderer, budgeted.store, observedMesher, {
      colorForChunk: lighting.colorForChunk,
      observeUploads,
      tileLookup: quadTileForLookup(blockNameFromKernel),
    })`)
