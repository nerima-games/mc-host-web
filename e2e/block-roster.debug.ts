import { expect } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { test } from './catalog/cases/measured'
import { startGameSession } from './helpers/session'

type Transport = {
  readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
}

test('every registered block is written to and read back from the loaded world', { tag: ['@ledger:content/block-types'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const observed = await page.evaluate(async (names) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as Transport
    const write = (block: string) => qa.dispatch('world.debug', 'setBlock', { block, x: 8, y: 63, z: 8 })
    const results: Array<{ name: string; write: unknown; read: unknown }> = []
    for (const name of names) {
      // Writing air over air is not a write, so another block goes there first.
      if (name === 'air') await write('stone')
      const written = await write(name)
      const snapshot = await qa.dispatch('gameplay', 'snapshot', null)
      results.push({
        name,
        write: written._tag === 'Success' ? (written.value as { _tag: string })._tag : written,
        read: (snapshot.value as { target: { block: unknown } }).target.block,
      })
    }
    return results
  }, BLOCK_TYPES)

  expect(observed).toHaveLength(BLOCK_TYPES.length)
  expect(observed).toEqual(BLOCK_TYPES.map((name) => ({ name, write: 'Written', read: Option.getOrThrow(blockIdOf(name)) })))
  expect(errors).toEqual([])
})
