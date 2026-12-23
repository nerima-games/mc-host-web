import { expect } from '@playwright/test'
import { test } from './catalog/cases/measured'
import { callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const MOB_KINDS = [
  'zombie', 'skeleton', 'spider', 'creeper', 'enderman', 'endermite', 'witch', 'zombie_villager', 'drowned',
  'zombified_piglin', 'blaze', 'ghast', 'shulker', 'cow', 'pig', 'sheep', 'chicken', 'squid', 'bat', 'bee',
] as const

type Snapshot = {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly behaviour?: { readonly ageTicks?: number } }>
  readonly renderedEntities: ReadonlyArray<{ readonly id: string }>
}

// Untagged: `content/mob-types` also asks for `ender_dragon` and `villager`, which `world.debug.spawn` cannot simulate.
test('spawned mobs tick and are drawn', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const ticked: string[] = []
  for (const kind of MOB_KINDS) {
    // Spawn coordinates are offsets from the player's feet.
    const spawned = await page.evaluate(async (entityKind) => {
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
        readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
      }
      return qa.dispatch('world.debug', 'spawn', { kind: entityKind, x: 6, y: 0, z: 0 })
    }, kind)
    expect(spawned, kind).toMatchObject({ _tag: 'Success', value: { kind } })
    const { id } = spawned.value as { id: string }

    await waitForSimulationProgress(
      page,
      async () => {
        const { frames, value } = await callQaWithFrames<Snapshot>(page, 'gameplay.snapshot')
        return {
          frames,
          value: {
            ageTicks: value.entities.find((entity) => entity.id === id)?.behaviour?.ageTicks,
            rendered: value.renderedEntities.some((entity) => entity.id === id),
          },
        }
      },
      ({ ageTicks, rendered }) => ageTicks !== undefined && ageTicks > 0 && rendered,
      { description: `${kind} ${id} ticks and is drawn` },
    )
    ticked.push(kind)
  }

  expect(ticked).toEqual([...MOB_KINDS])
  expect(errors).toEqual([])
})
