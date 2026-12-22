import pathlib
import sys

path = pathlib.Path(sys.argv[1]) / 'e2e/smoke.e2e.ts'
source = path.read_text()
start = "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))"
end = "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))"
assert source.count(start) == 1 and source.count(end) == 1
source = source.replace(start, """    await page.evaluate(() => { performance.clearMeasures() })
    const au1Start = Date.now()
""" + start)
source = source.replace(end, end + """
    const au1ElapsedMs = Date.now() - au1Start
    const measures = await page.evaluate(() => performance.getEntriesByType('measure').map(({ name, startTime, duration }) => ({ name, startTime, duration })))
    await import('node:fs/promises').then(({ writeFile }) => writeFile(`${process.env['AU1_OUTPUT']}-${test.info().retry}.json`, JSON.stringify({ framesAtStart, framesAtEnd, elapsedMs: au1ElapsedMs, measures })))
""")
path.write_text(source)

frame_path = pathlib.Path(sys.argv[1]) / 'apps/web/tick/host-frame.ts'
source = frame_path.read_text()
needle = '    const stepped = yield* context.fixedStep.runFrame('
assert source.count(needle) == 1
source = source.replace(needle, "    performance.mark('au1-simulation-start')\n" + needle)
needle = '    if (halted || !context.presents()) return'
assert source.count(needle) == 1
source = source.replace(needle, "    performance.measure('au1-simulation', 'au1-simulation-start')\n" + needle)
source = source.replace(needle, "    performance.measure(`au1-ticks:${stepped.ticks}:overloaded:${stepped.overloaded}`, { start: performance.now(), duration: 0 })\n" + needle)
frame_path.write_text(source)

host_path = pathlib.Path(sys.argv[1]) / 'apps/web/entrypoints/host-frame.ts'
source = host_path.read_text()
for before, after, name in [
    ('        const presentationStages = yield* Effect.exit(context.runFrameStages(timing.deltaSecs))', '        if (Exit.isFailure(presentationStages)) {', 'render-stages'),
    ('        yield* runFramePresentation(', '        const musicResult = yield* updateHostMusic(context.music, nowSecs)', 'presentation'),
]:
    if name == 'presentation' and after not in source:
        after = '        yield* updateHostMusic(context.music, nowSecs)'
    assert source.count(before) == 1 and source.count(after) == 1
    source = source.replace(before, f"        performance.mark('au1-{name}-start')\n" + before)
    source = source.replace(after, f"        performance.measure('au1-{name}', 'au1-{name}-start')\n" + after)
music = '        const musicResult = yield* updateHostMusic(context.music, nowSecs)'
if music in source:
    source = source.replace(music, "        performance.mark('au1-music-start')\n" + music + "\n        performance.measure('au1-music', 'au1-music-start')")
else:
    music = '        yield* updateHostMusic(context.music, nowSecs)'
    assert source.count(music) == 1
    source = source.replace(music, "        performance.mark('au1-music-start')\n" + music + "\n        performance.measure('au1-music', 'au1-music-start')")
host_path.write_text(source)

source = host_path.read_text()
for before, after, name in [
    ('        const frame = runTickFrameInput(', '        if (frame === undefined)', 'input'),
    ('        const movement = yield* runTickPlayerMovement(', '        if (movement === undefined)', 'movement'),
    ('        const postFrame = yield* runTickPostFrame(', '        yield* runTickPostFrameGameplay(', 'post-frame'),
    ('        yield* runTickPostFrameGameplay(', '        recordPressurePlateSample(', 'gameplay'),
    ('        recordPressurePlateSample(', "        return 'continue' as const", 'pressure-plate'),
]:
    assert source.count(before) == 1 and source.count(after) == 1, name
    source = source.replace(before, f"        performance.mark('au1-tick-{name}-start')\n" + before)
    source = source.replace(after, f"        performance.measure('au1-tick-{name}', 'au1-tick-{name}-start')\n" + after)
host_path.write_text(source)

source = host_path.read_text()
needle = 'Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true })'
replacement = """Effect.forEach(stages, (stage) => Effect.gen(function* () {
    const start = performance.now()
    yield* stage.run(deltaSecs)
    performance.measure(`au1-stage:${stage.id}`, { start, end: performance.now() })
  }), { discard: true })"""
assert source.count(needle) == 1
host_path.write_text(source.replace(needle, replacement))

stream_path = pathlib.Path(sys.argv[1]) / 'apps/web/tick/post-frame-gameplay.ts'
source = stream_path.read_text()
needle = """  yield* streamAround(
    currentChunkContext(),
    postFramePose.feetPosition.x,
    postFramePose.feetPosition.z,
  )"""
assert source.count(needle) == 1
source = source.replace(needle, "  performance.mark('au1-stream-start')\n" + needle + "\n  performance.measure('au1-stream', 'au1-stream-start')")
stream_path.write_text(source)

save_path = pathlib.Path(sys.argv[1]) / 'apps/web/entrypoints/host-save-snapshot.ts'
source = save_path.read_text()
needle = '  snapshotState: () => Effect.runPromise(context.frameBoundary.outsideFrame(snapshotHostSession(context.snapshot()))),'
replacement = """  snapshotState: () => {
    const start = performance.now()
    return Effect.runPromise(context.frameBoundary.outsideFrame(snapshotHostSession(context.snapshot())))
      .finally(() => performance.measure('au1-save-snapshot', { start, end: performance.now() }))
  },"""
assert source.count(needle) == 1
save_path.write_text(source.replace(needle, replacement))
