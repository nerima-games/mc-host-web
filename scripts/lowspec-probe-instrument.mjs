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
replaceOnce('apps/web/entrypoints/host-session-overlays.ts',
  '        arrival = to\n        renderTravel(to, 0, 0)',
  "        console.log('probe:travel-begin', performance.now(), to.destination)\n        arrival = to\n        renderTravel(to, 0, 0)")
replaceOnce('apps/web/entrypoints/host-session-overlays.ts',
  '      progress: (done, total) => {',
  "      progress: (done, total) => {\n        console.log('probe:travel-progress', performance.now(), done, total)")
replaceOnce('apps/web/qa-screens-debug.ts',
  "freeze: frameOperation('freeze', Schema.Null, () => Effect.sync(() => { deps.freeze(); return null })),",
  "freeze: frameOperation('freeze', Schema.Null, () => Effect.sync(() => { console.log('probe:freeze-executed', performance.now()); deps.freeze(); return null })),")
replaceOnce('apps/web/qa-screens-debug.ts',
  '    run: (value) => deps.atFrameBoundaryEffect(Effect.suspend(() => run(value))),',
  "    run: (value) => { console.log('probe:qa-enqueued', performance.now(), name); return deps.atFrameBoundaryEffect(Effect.suspend(() => run(value))) },")
replaceOnce('e2e/screens/capture.screens.ts',
  '    const page = await context.newPage()',
  "    const page = await context.newPage()\n    page.on('console', (message) => { if (message.text().startsWith('probe:')) console.log(message.text()) })")
replaceOnce('e2e/screens/catalog/lane-b.ts',
  '  await start()\n',
  "  console.log('probe:travel-action-start', Date.now(), destination)\n  await start()\n")
const mainPath = join(root, 'apps/web/main.ts')
if (readFileSync(mainPath, 'utf8').includes('        captureFreeze.freeze()')) {
  replaceOnce('apps/web/main.ts', '        captureFreeze.freeze()', "        console.log('probe:freeze-travel-executed', performance.now(), destination)\n        captureFreeze.freeze()")
}
const travelTestPath = join(root, 'e2e/screens/catalog/lane-b.ts')
if (readFileSync(travelTestPath, 'utf8').includes("      void window.__NERIMA_GAMES_QA__?.dispatch('screens.debug', 'freeze', null)")) {
  replaceOnce('e2e/screens/catalog/lane-b.ts',
    "      void window.__NERIMA_GAMES_QA__?.dispatch('screens.debug', 'freeze', null)",
    "      console.log('probe:travel-visible', performance.now(), selector)\n      void window.__NERIMA_GAMES_QA__?.dispatch('screens.debug', 'freeze', null)")
}
replaceOnce('apps/web/structure-markers.ts',
  '      yield* context.chunkStore.load(coord)',
  "      const probeSavedStarted = performance.now()\n      yield* context.chunkStore.load(coord).pipe(Effect.ensuring(Effect.sync(() => performance.measure('probe:store-saved', { start: probeSavedStarted, end: performance.now() }))))")
replaceOnce('apps/web/structure-markers.ts',
  '    const { naturalStructureMarkers } = yield* decodeMarkedChunk(yield* context.chunkStore.load(coord))',
  "    const probeNewStarted = performance.now()\n    const probeNewChunk = yield* context.chunkStore.load(coord).pipe(Effect.ensuring(Effect.sync(() => performance.measure('probe:store-new', { start: probeNewStarted, end: performance.now() }))))\n    const { naturalStructureMarkers } = yield* decodeMarkedChunk(probeNewChunk)")
replaceOnce('apps/web/entrypoints/host-frame.ts',
  '  context.frameBoundary.frame(Effect.gen(function* () {',
  '  context.frameBoundary.frame(Effect.suspend(() => {\n    const probeFrameStarted = performance.now()\n    return Effect.gen(function* () {')
replaceOnce('apps/web/entrypoints/host-frame.ts',
  '  }))\n\nexport const runHostStages',
  "    }).pipe(Effect.ensuring(Effect.sync(() => performance.measure('probe:frame', { start: probeFrameStarted, end: performance.now() }))))\n  }))\n\nexport const runHostStages")
const timedTick = readFileSync(join(root, 'apps/web/entrypoints/host-frame.ts'), 'utf8')
  .includes("      tick: ({ input, tick }, nativeInputQueue) => context.timings.timed('host:tick', Effect.gen(function* () {")
const tickStart = timedTick
  ? "      tick: ({ input, tick }, nativeInputQueue) => context.timings.timed('host:tick', Effect.gen(function* () {"
  : '      tick: ({ input, tick }, nativeInputQueue) => Effect.gen(function* () {'
const instrumentedTickStart = timedTick
  ? "      tick: ({ input, tick }, nativeInputQueue) => context.timings.timed('host:tick', Effect.suspend(() => {"
  : '      tick: ({ input, tick }, nativeInputQueue) => Effect.suspend(() => {'
replaceOnce('apps/web/entrypoints/host-frame.ts',
  tickStart,
  `${instrumentedTickStart}
        const probeTickStarted = performance.now()
        const probeStage = <A, E, R>(name: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
          Effect.suspend(() => {
            const started = performance.now()
            return work.pipe(Effect.ensuring(Effect.sync(() => performance.measure('probe:tick-stage:' + name, { start: started, end: performance.now() }))))
          })
        return Effect.gen(function* () {`)
const tickEnd = timedTick ? '      })),\n      presents: () => !context.paused(),' : '      }),\n      presents: () => !context.paused(),'
replaceOnce('apps/web/entrypoints/host-frame.ts', tickEnd,
  "        }).pipe(Effect.ensuring(Effect.sync(() => performance.measure('probe:tick', { start: probeTickStarted, end: performance.now() }))))\n" + tickEnd)
for (const [name, expression] of [
  ['held', 'context.updateHeldToolInput(frame)'],
  ['weather-input', 'submitWeatherInput(weatherContext, frame.dead)'],
  ['movement', 'runTickPlayerMovement(context.h5a, frame)'],
  ['pick-block', 'context.h5c.services.pickBlock.follow'],
  ['post-frame', 'runTickPostFrame(context.h5b, { frame, movement, ticksTotal })'],
  ['gameplay', 'runTickPostFrameGameplay(context.h5c, { frame, movement, postFrame, nowSecs })'],
  ['weather-events', 'applyWeatherEvents(weatherContext, nowSecs, postFrame.dimensionChanged)'],
]) {
  replaceOnce('apps/web/entrypoints/host-frame.ts', `yield* ${expression}`, `yield* probeStage('${name}', ${expression})`)
}
replaceOnce('apps/web/entrypoints/host-frame.ts',
  '        const frame = runTickFrameInput({ ...context.h5a, state: { ...context.h5a.state, nativeInputQueue } }, nowSecs, input)',
  `        const probeInputStarted = performance.now()
        const frame = runTickFrameInput({ ...context.h5a, state: { ...context.h5a.state, nativeInputQueue } }, nowSecs, input)
        performance.measure('probe:tick-stage:frame-input', { start: probeInputStarted, end: performance.now() })`)
replaceOnce('apps/web/entrypoints/host-frame.ts',
  `yield* runCaveAmbience({
          h5a: context.h5a,
          audio: context.h5b.audio,
          random: Math.random,
          remainingSecs: context.caveAmbienceRemainingSecs,
        }, frame.dead)`,
  `yield* probeStage('cave-ambience', runCaveAmbience({
          h5a: context.h5a,
          audio: context.h5b.audio,
          random: Math.random,
          remainingSecs: context.caveAmbienceRemainingSecs,
        }, frame.dead))`)
replaceOnce('apps/web/entrypoints/host-frame.ts',
  '        recordPressurePlateSample(context.h5c.services.pressurePlateObservation, Number(tick), postFrame.dimensionAfterFrame,',
  `        const probePlateStarted = performance.now()
        recordPressurePlateSample(context.h5c.services.pressurePlateObservation, Number(tick), postFrame.dimensionAfterFrame,`)
replaceOnce('apps/web/entrypoints/host-frame.ts',
  `          })
        return 'continue' as const`,
  `          })
        performance.measure('probe:tick-stage:pressure-plate', { start: probePlateStarted, end: performance.now() })
        return 'continue' as const`)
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
