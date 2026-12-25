import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { test } from './catalog/cases/measured'
import { callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { setBlock, travel } from './helpers/world'

type Transport = {
  readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
}

const OPEN_DOOR = BLOCK_TYPES.indexOf('door_open')

const writeAndRead = (page: Page, blocks: ReadonlyArray<BlockType>) => page.evaluate(async (names) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as Transport
  const write = (block: string) => qa.dispatch('world.debug', 'setBlock', { block, x: 8, y: 63, z: 8 })
  // A failed dispatch is reported in its block's row, with the error it carried.
  const describe = (error: unknown): string => error instanceof Error
    ? `${error.name}: ${error.message}; ${describe(error.cause)}`
    : JSON.stringify(error, (_, value: unknown) => value instanceof Error ? describe(value) : value) ?? ''
  const results: Array<{ name: string; write: unknown; read: unknown }> = []
  for (const name of names) {
    // Writing air over air is not a write, so another block goes there first.
    if (name === 'air') await write('stone')
    const written = await write(name)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const snapshot = await qa.dispatch('gameplay', 'snapshot', null)
    results.push({
      name,
      write: written._tag === 'Success' ? (written.value as { _tag: string })._tag : describe(written.error),
      read: snapshot._tag === 'Success' ? (snapshot.value as { target: { block: unknown } }).target.block : describe(snapshot.error),
    })
  }
  return results
}, blocks)

/** A torch written now powers its wire in the first redstone tick that also evaluates every block written before it. */
const untilRedstoneTick = async (page: Page): Promise<void> => {
  const wire = { x: 3, y: 63, z: 8 }
  await setBlock(page, { block: 'redstone_wire', ...wire })
  await setBlock(page, { block: 'redstone_torch', ...wire, x: 2 })
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<number | null>(page, 'redstone.powerAt', wire),
    (level) => level !== null && level > 0,
    { description: 'a redstone tick evaluates the written blocks' },
  )
}

test('every registered block is written to and read back from the loaded world', { tag: ['@ledger:content/block-types'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  // The written block is near the origin, which is only loaded while the player is there.
  await travel(page, { x: 8, z: 8 })
  expect(BLOCK_TYPES[OPEN_DOOR - 1]).toBe('door')
  const beforeOpenDoor = await writeAndRead(page, BLOCK_TYPES.slice(0, OPEN_DOOR))
  // The circuit closes an unpowered open door in a cell it has not evaluated yet, so the closed door waits for a tick.
  await untilRedstoneTick(page)
  const observed = [...beforeOpenDoor, ...await writeAndRead(page, BLOCK_TYPES.slice(OPEN_DOOR))]

  expect(observed).toHaveLength(BLOCK_TYPES.length)
  expect(observed).toEqual(BLOCK_TYPES.map((name) => ({ name, write: 'Written', read: Option.getOrThrow(blockIdOf(name)) })))
  expect(errors).toEqual([])
})
