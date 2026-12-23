import { expect, type Page } from '@playwright/test'
import { createServer, type ViteDevServer } from 'vite'

import { E2E_DEBUG_BASE_URL, E2E_DEBUG_PORT } from '../../../playwright.config'
import { callQa } from '../../helpers/qa'
import { autoStartSessions } from '../../helpers/session'
import { test } from '../cases/measured'

type Cell = { readonly block: string; readonly x: number; readonly y: number; readonly z: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

// The redstone parts the host's circuit scan recognises (redstone-container-runtime.ts).
const PARTS = [
  'redstone_wire', 'redstone_torch', 'lever', 'stone_button', 'repeater', 'redstone_lamp', 'observer',
  'comparator', 'dispenser', 'dropper', 'hopper', 'pressure_plate', 'piston', 'powered_rail', 'door',
] as const
type Part = typeof PARTS[number]

const DIRECTIONS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const
const POWERED: Partial<Record<Part, string>> = { redstone_lamp: 'redstone_lamp_lit', door: 'door_open' }

// world.debug exists only in the screens-debug build, which the catalog config does not serve.
let server: ViteDevServer
test.beforeAll(async () => {
  server = await createServer({ mode: 'screens-debug', server: { host: '127.0.0.1', port: E2E_DEBUG_PORT, strictPort: true } })
  await server.listen()
})
test.afterAll(async () => { await server.close() })

const boot = async (page: Page, session: string): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`${E2E_DEBUG_BASE_URL}/?session=${session}&create=1&name=${session}&mode=creative`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
}

/** Writes each cell and reports the outcome tag; `Unchanged` means the block was already there. */
const writeCells = (page: Page, cells: readonly Cell[]): Promise<readonly string[]> => page.evaluate(async (inputs) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: { _tag: string }; error?: unknown }>
  }
  const outcomes: string[] = []
  for (let start = 0; start < inputs.length; start += 200) {
    const batch = await Promise.all(inputs.slice(start, start + 200).map((input) => qa.dispatch('world.debug', 'setBlock', input)))
    outcomes.push(...batch.map((result) => result._tag === 'Success' ? result.value!._tag : `Failure ${JSON.stringify(result.error)}`))
  }
  return outcomes
}, cells)

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')

const advance = async (page: Page, secs: number): Promise<void> => {
  // Portal travel can leave the QA transport absent for a moment.
  await page.waitForFunction(() => Reflect.has(window, '__NERIMA_GAMES_QA__'), undefined, { timeout: 120_000 })
  const from = (await snapshot(page)).environmentalContact.simulationElapsedSecs
  await expect.poll(async () => (await snapshot(page)).environmentalContact.simulationElapsedSecs, { timeout: 300_000 })
    .toBeGreaterThan(from + secs)
}

// A debug write does not mark the circuit dirty; this command does.
const rescan = async (page: Page): Promise<void> => {
  await callQa(page, 'gameplay.mutateObserverInput')
  await advance(page, 2)
}

const stand = async (page: Page): Promise<{ x: number; y: number; z: number }> => {
  await callQa(page, 'gameplay.seedRedstoneFixtures')
  const { x, y, z } = (await snapshot(page)).pose.feetPosition
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) }
}

const readBack = async (page: Page, expected: readonly (Cell & { readonly label: string })[]): Promise<string[]> => {
  const outcomes = await writeCells(page, expected.map(({ block, x, y, z }) => ({ block, x, y, z })))
  return expected.flatMap((cell, index) => outcomes[index] === 'Unchanged' ? [] : [`${cell.label}: expected ${cell.block} (${outcomes[index]!})`])
}

/** A failed combination fails the case; an unchecked one keeps a clean run at not-run. */
const conclude = (checked: number, defects: readonly string[], uncovered: string): void => {
  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} of ${String(checked)} checks failed`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: ${uncovered}`)
}

test('G-20 redstone parts place, react to a torch, and survive reload and travel', { tag: ['@catalog:t2/G-20'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const events: string[] = []
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) events.push(`navigated ${frame.url()}`) })
  page.on('console', (message) => { if (message.type() === 'error' || message.text().includes('[vite]')) events.push(message.text()) })
  await boot(page, 'catalog-s09-g20')
  const base = await stand(page)
  const parts = PARTS.map((block, index) => ({ block, x: base.x - 14 + (index % 5) * 6, y: base.y + 8, z: base.z - 12 + Math.floor(index / 5) * 6 }))
  const defects: string[] = []
  const placed = await writeCells(page, parts)
  placed.forEach((outcome, index) => { if (outcome !== 'Written') defects.push(`${parts[index]!.block} place: ${outcome}`) })

  // Output: a torch beside each consumer drives it.
  const consumers = parts.filter((part) => part.block === 'redstone_lamp' || part.block === 'door' || part.block === 'piston')
  await writeCells(page, consumers.map((part) => ({ block: 'redstone_torch', x: part.x + 1, y: part.y, z: part.z })))
  await rescan(page)
  const driven = parts.map((part) => ({ ...part, block: POWERED[part.block as Part] ?? part.block, label: `${part.block} under torch input` }))
  defects.push(...await readBack(page, driven))
  const piston = consumers.find((part) => part.block === 'piston')!
  defects.push(...await readBack(page, [{ block: 'piston_head', x: piston.x, y: piston.y, z: piston.z - 1, label: 'piston extends when powered' }]))

  await callQa(page, 'persistence.flush')
  await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved', { timeout: 120_000 })
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
  defects.push(...await readBack(page, driven.map((cell) => ({ ...cell, label: `${cell.label} after reload` }))))

  events.length = 0
  try {
    await callQa(page, 'gameplay.seedPortalEncounter')
    await advance(page, 2)
    await stand(page)
    await advance(page, 2)
    defects.push(...await readBack(page, driven.map((cell) => ({ ...cell, label: `${cell.label} after far travel` }))))
  } catch (error) {
    const state = await page.locator('body').getAttribute('data-mc-compose-boot')
    defects.push(`far travel: ${String(error).slice(0, 200)}; boot ${String(state)} at ${page.url()}; events: ${events.join(' | ').slice(0, 400)}`)
  }
  defects.push(...errors.map((error) => `page error: ${error}`))

  conclude(PARTS.length * 4 + 1, defects, 'lever, button and plate inputs, repeater and observer delays, dispenser, dropper, hopper, comparator outputs, multiplayer')
})

test('X-11 every redstone part beside every other part in six directions', { tag: ['@catalog:t3/X-11'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await boot(page, 'catalog-s09-x11')
  const base = await stand(page)
  const cells: (Cell & { readonly label: string })[] = []
  const expected: (Cell & { readonly label: string })[] = []
  let excluded = 0
  DIRECTIONS.forEach(([dx, dy, dz], direction) => {
    PARTS.forEach((first, row) => {
      // Pairs stay inside the 3x3 loaded chunks, x and z in [-16, 31].
      PARTS.forEach((second, column) => {
        // A powered piston moves what is in front of it, so no expected state holds here.
        if ((first === 'piston' && second === 'redstone_torch') || (first === 'redstone_torch' && second === 'piston')) { excluded += 1; return }
        const origin = { x: base.x - 23 + column * 3, y: base.y + 8 + direction * 4, z: base.z - 25 + row * 3 }
        const pair = [
          { block: first, ...origin, other: second, towardOther: dy },
          { block: second, x: origin.x + dx, y: origin.y + dy, z: origin.z + dz, other: first, towardOther: -dy },
        ]
        for (const cell of pair) {
          const label = `${first} + ${second} @ ${String([dx, dy, dz])}`
          // A standing torch does not power the block it stands on (the one below it).
          const lit = cell.other === 'redstone_torch' && cell.towardOther !== 1
          cells.push({ block: cell.block, x: cell.x, y: cell.y, z: cell.z, label })
          expected.push({ block: (lit ? POWERED[cell.block] : undefined) ?? cell.block, x: cell.x, y: cell.y, z: cell.z, label })
        }
      })
    })
  })
  const placed = await writeCells(page, cells)
  const unplaced = placed.flatMap((outcome, index) => outcome === 'Written' ? [] : [`${cells[index]!.label} place: ${outcome}`])
  await rescan(page)
  const defects = [...unplaced, ...await readBack(page, expected), ...errors.map((error) => `page error: ${error}`)]
  await test.info().attach('x-11-failures.json', { body: Buffer.from(JSON.stringify(defects)), contentType: 'application/json' })

  conclude(cells.length / 2, defects, `${String(excluded)} piston-torch pairs, signals driven by lever, button, plate, repeater, comparator or observer`)
})
