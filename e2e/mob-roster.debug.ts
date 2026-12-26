import { expect } from '@playwright/test'
import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

// The reference roster's other two kinds, `villager` and `ender_dragon`, come from the generated world.
// The creeper is last because its blast kills a mob that is still being checked.
const SPAWNED_KINDS = [
  'zombie', 'skeleton', 'spider', 'enderman', 'witch', 'zombie_villager', 'drowned', 'blaze', 'ghast',
  'shulker', 'cow', 'pig', 'sheep', 'chicken', 'squid', 'bat', 'bee', 'creeper',
] as const

type Snapshot = {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly behaviour?: { readonly ageTicks?: number } }>
  readonly renderedEntities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  }>
  readonly villagers: ReadonlyArray<{ readonly id: string }>
}

test('every reference mob is drawn by the running host', { tag: '@ledger:content/mob-types' }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const ticked: string[] = []
  for (const kind of SPAWNED_KINDS) {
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

  expect(ticked).toEqual([...SPAWNED_KINDS])

  const village = await callQa<Snapshot>(page, 'gameplay.seedVillageTradingEncounter')
  const residents = village.villagers.map(({ id }) => id).filter((id) => id.startsWith('village:'))
  expect(residents).not.toEqual([])
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    ({ renderedEntities }) => renderedEntities.some(({ id, kind }) => kind === 'villager' && residents.includes(id)),
    { description: 'a generated village resident is drawn' },
  )

  await callQa(page, 'gameplay.enterEnd')
  const dragonOf = ({ renderedEntities }: Snapshot) => renderedEntities.find(({ kind }) => kind === 'ender_dragon')
  const arrived = await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (snapshot) => dragonOf(snapshot) !== undefined,
    { description: 'the ender dragon is drawn in the End' },
  )
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (snapshot) => {
      const position = dragonOf(snapshot)?.feetPosition
      return position !== undefined && JSON.stringify(position) !== JSON.stringify(dragonOf(arrived)!.feetPosition)
    },
    { description: 'the ender dragon flies' },
  )
  expect(errors).toEqual([])
})
