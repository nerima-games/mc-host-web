import { test } from '@playwright/test'
import { BLOCK_TYPES } from '@nerima-games/mc-kernel'
import { startGameSession } from './helpers/session'
import { travel } from './helpers/world'

test('G22ROSTER where the time of a written block goes', async ({ page }) => {
  test.setTimeout(6 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await travel(page, { x: 8, z: 8 })
  for (const mode of ['snapshot only', 'write one block twice', 'write every block'] as const) {
    const result = await page.evaluate(async ({ blocks, chosen }) => {
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown> }
      const totals = { write: 0, frame: 0, snapshot: 0 }
      const slow: Array<readonly [string, number]> = []
      const frames = () => Number(document.body.dataset['frames'])
      const firstFrame = frames()
      const from = performance.now()
      const names = chosen === 'write every block' ? blocks : blocks.slice(0, 40)
      for (const [index, name] of names.entries()) {
        const start = performance.now()
        if (chosen !== 'snapshot only') {
          await qa.dispatch('world.debug', 'setBlock', { block: chosen === 'write every block' ? name : index % 2 === 0 ? 'stone' : 'dirt', x: 8, y: 63, z: 8 })
        }
        const written = performance.now()
        await new Promise<void>((resolve) => requestAnimationFrame(() => { resolve() }))
        const drawn = performance.now()
        await qa.dispatch('gameplay', 'snapshot', null)
        const read = performance.now()
        totals.write += written - start
        totals.frame += drawn - written
        totals.snapshot += read - drawn
        slow.push([name, Math.round(read - start)])
      }
      const ms = performance.now() - from
      return {
        blocks: names.length, ms: Math.round(ms), perBlockMs: Math.round(ms / names.length),
        frames: frames() - firstFrame, fps: Math.round((frames() - firstFrame) / ms * 10_000) / 10,
        write: Math.round(totals.write), frame: Math.round(totals.frame), snapshot: Math.round(totals.snapshot),
        quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality') ?? null,
        slowest: slow.sort((one, other) => other[1] - one[1]).slice(0, 6),
      }
    }, { blocks: BLOCK_TYPES, chosen: mode })
    console.log(`CAUSE ${test.info().project.name} roster ${mode} ${JSON.stringify(result)}`)
  }
})
