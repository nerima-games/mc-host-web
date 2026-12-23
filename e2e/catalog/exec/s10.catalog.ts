import { stripVTControlCharacters } from 'node:util'

import { expect, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { autoStartSessions } from '../../helpers/session'
import { test } from '../cases/measured'

type Snapshot = {
  readonly dimension: string
  readonly activeChunkDimension: string
  readonly dead: boolean
}

const DIMENSIONS = ['overworld', 'nether', 'end'] as const
const ENTER = { overworld: 'gameplay.enterOverworld', nether: 'gameplay.enterNether', end: 'gameplay.enterEnd' } as const

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')
const running = (page: Page): Promise<void> =>
  expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })

const boot = async (page: Page, session: string, mode: 'survival' | 'creative'): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`/?session=${session}&create=1&name=${session}&mode=${mode}`)
  await running(page)
}

const enter = async (page: Page, dimension: typeof DIMENSIONS[number]): Promise<void> => {
  await callQa(page, ENTER[dimension])
  const state = await snapshot(page)
  expect([state.dimension, state.activeChunkDimension]).toEqual([dimension, dimension])
}

const saveAndReload = async (page: Page): Promise<void> => {
  await callQa(page, 'persistence.flush')
  await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved', { timeout: 60_000 })
  await page.reload()
  await running(page)
}

const die = async (page: Page): Promise<void> => {
  for (let hit = 0; hit < 30 && !(await snapshot(page)).dead; hit += 1) await callQa(page, 'gameplay.damage')
  expect((await snapshot(page)).dead).toBe(true)
  await callQa(page, 'gameplay.respawn')
  const state = await snapshot(page)
  expect([state.dead, state.dimension]).toEqual([false, 'overworld'])
}

const checker = () => {
  const defects: string[] = []
  let checked = 0
  return {
    defects,
    count: () => checked,
    check: async (label: string, probe: () => Promise<unknown>): Promise<void> => {
      checked += 1
      try {
        await probe()
      } catch (error) {
        defects.push(`${label}: ${stripVTControlCharacters(String(error)).replace(/\s+/g, ' ').slice(0, 300)}`)
      }
    },
  }
}

/** A failed combination fails the case; an unchecked one keeps a clean run at not-run. */
const conclude = (checked: number, defects: readonly string[], uncovered: string): void => {
  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} of ${String(checked)} checks failed`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: ${uncovered}`)
}

test('G-21 each dimension can be entered, left, saved and died in', { tag: ['@catalog:t2/G-21'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await boot(page, 'catalog-s10-g21', 'survival')
  const results = checker()
  for (const dimension of DIMENSIONS) {
    // The QA command writes the dimension it reads back, so entering is setup, not a check.
    await results.check(`${dimension} save and reload`, async () => {
      await enter(page, dimension)
      await saveAndReload(page)
      expect((await snapshot(page)).dimension).toBe(dimension)
    })
    await results.check(`${dimension} death respawns in the overworld`, async () => {
      await enter(page, dimension)
      await die(page)
    })
  }
  results.defects.push(...errors.map((error) => `page error: ${error}`))
  conclude(results.count(), results.defects, 'entering and leaving through portals, sky, terrain, sleeping')
})

test('M-01 save and death work in every mode and dimension', { tag: ['@catalog:t2/M-01'] }, async ({ page }) => {
  const results = checker()
  for (const mode of ['survival', 'creative'] as const) {
    await boot(page, `catalog-s10-m01-${mode}`, mode)
    for (const dimension of DIMENSIONS) {
      await results.check(`${mode} ${dimension} save`, async () => {
        await enter(page, dimension)
        await saveAndReload(page)
        expect((await snapshot(page)).dimension).toBe(dimension)
      })
      // Creative players take no damage, so death is a survival operation.
      if (mode === 'survival') {
        await results.check(`${mode} ${dimension} death`, async () => {
          await enter(page, dimension)
          await die(page)
        })
      }
    }
  }
  conclude(results.count(), results.defects, 'mining, placing, attacking, eating, containers, sleeping, riding, portals')
})
