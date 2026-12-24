import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

const SKELETON_DISTANCE = 10

test('a skeleton at range shoots an arrow that is drawn and hurts', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const result = await page.evaluate(async (distance) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
    }
    const run = async (namespace: string, operation: string, input: unknown) => {
      const outcome = await qa.dispatch(namespace, operation, input)
      if (outcome._tag === 'Failure') throw new Error(`${namespace}.${operation}: ${JSON.stringify(outcome.error)}`)
      return outcome.value
    }
    type Snapshot = {
      readonly vitals: { readonly healthPoints: number }
      readonly renderedEntities: ReadonlyArray<{ readonly id: string; readonly kind: string }>
      readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
    }
    const snapshot = () => run('gameplay', 'snapshot', null) as Promise<Snapshot>
    await run('world', 'travel', { x: 8, z: 8 })
    // Night, so that daylight does not burn the skeleton.
    await run('world.debug', 'setTime', 18_000)
    const feet = (await snapshot()).pose.feetPosition
    const x = Math.floor(feet.x)
    const y = Math.floor(feet.y)
    const z = Math.floor(feet.z)
    // A level, open lane from the player to the skeleton.
    for (let dx = -1; dx <= distance + 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        await run('world.debug', 'setBlock', { block: 'stone', x: x + dx, y: y - 1, z: z + dz })
        for (let dy = 0; dy < 4; dy += 1) await run('world.debug', 'setBlock', { block: 'air', x: x + dx, y: y + dy, z: z + dz })
      }
    }
    const start = (await snapshot()).vitals.healthPoints
    await run('world.debug', 'spawn', { kind: 'skeleton', x: distance, y: 0, z: 0 })
    let arrowDrawn = false
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      const current = await snapshot()
      arrowDrawn ||= current.renderedEntities.some(({ id, kind }) => kind === 'arrow' && id.startsWith('projectile:mx-gameplay:mob:'))
      if (arrowDrawn && current.vitals.healthPoints < start) return { arrowDrawn, hurt: true }
      await new Promise((resolve) => { requestAnimationFrame(resolve) })
    }
    return { arrowDrawn, hurt: false }
  }, SKELETON_DISTANCE)
  expect(result).toEqual({ arrowDrawn: true, hurt: true })
})
