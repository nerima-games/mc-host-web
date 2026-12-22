import pathlib
import sys

path = pathlib.Path(sys.argv[1]) / 'e2e/smoke.e2e.ts'
source = path.read_text()
start = "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))"
end = "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))"
assert source.count(start) == 1 and source.count(end) == 1
source = source.replace(start, """    const au1Cdp = await page.context().newCDPSession(page)
    await au1Cdp.send('Profiler.enable')
    await au1Cdp.send('Profiler.start')
    const au1Start = Date.now()
""" + start)
source = source.replace(end, end + """
    const au1ElapsedMs = Date.now() - au1Start
    const au1Profile = await au1Cdp.send('Profiler.stop')
    await import('node:fs/promises').then(({ writeFile }) => writeFile(`${process.env['AU1_OUTPUT']}-${test.info().retry}.json`, JSON.stringify({ framesAtStart, framesAtEnd, elapsedMs: au1ElapsedMs, profile: au1Profile.profile })))
""")
path.write_text(source)
