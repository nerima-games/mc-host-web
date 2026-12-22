import { stripVTControlCharacters } from 'node:util'

import { expect, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { autoStartSessions, startGameSession } from '../../helpers/session'
import { test } from '../cases/measured'

type Snapshot = {
  readonly dimension: string
  readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
  readonly vitals: { readonly healthPoints: number; readonly hungerPoints: number }
  readonly inventory: { readonly slots: readonly unknown[]; readonly equipment: unknown }
  readonly itemMetadata: unknown
  readonly entities: readonly { readonly id: string; readonly kind: string }[]
}

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')
const body = (page: Page) => page.locator('body')

const running = (page: Page): Promise<void> =>
  expect(body(page)).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })

const boot = async (page: Page, session: string): Promise<void> => {
  await startGameSession(page, session)
  await running(page)
}

const reopen = async (page: Page): Promise<Page> => {
  await page.reload()
  await running(page)
  return page
}

const saved = (page: Page): Promise<void> =>
  expect(body(page)).toHaveAttribute('data-session-persistence', 'saved', { timeout: 60_000 })

/** A failed combination fails the case; an unchecked one keeps a clean run at not-run. */
const conclude = (checked: number, defects: readonly string[], uncovered: string): void => {
  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} of ${String(checked)} checks failed`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: ${uncovered}`)
}

// The mobs a fixture adds are the only entities whose survival a reload must keep.
const ITEMS: readonly (readonly [string, (state: Snapshot, seeded: readonly string[]) => unknown])[] = [
  ['position', (state) => Object.values(state.pose.feetPosition).map((value) => Math.round(value))],
  ['dimension', (state) => state.dimension],
  ['inventory', (state) => state.inventory.slots],
  ['equipment', (state) => state.inventory.equipment],
  ['item metadata', (state) => state.itemMetadata],
  ['entities', (state, seeded) => state.entities.map(({ id }) => id).filter((id) => seeded.includes(id))],
]

// Each inventory fixture resets the other's state, so equipment and item metadata take separate sessions.
const VARIANTS = [
  { name: 'armor', command: 'gameplay.seedIronArmor', item: 'equipment', marker: 'iron_helmet' },
  { name: 'chest', command: 'gameplay.seedChestTransferMetadata', item: 'item metadata', marker: 'efficiency' },
] as const
type Variant = typeof VARIANTS[number]

const seed = async (page: Page, variant: Variant): Promise<readonly string[]> => {
  const before = new Set((await snapshot(page)).entities.map(({ id }) => id))
  await callQa(page, 'gameplay.seedMeleeDropEncounter')
  const seeded = (await snapshot(page)).entities.map(({ id }) => id).filter((id) => !before.has(id))
  await callQa(page, variant.command)
  for (let hit = 0; hit < 3; hit += 1) await callQa(page, 'gameplay.damage')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true', { timeout: 60_000 })
  // An empty seed would make every comparison below pass vacuously.
  const state = await snapshot(page)
  expect(seeded.length).toBeGreaterThan(0)
  expect(JSON.stringify([state.inventory.equipment, state.itemMetadata])).toContain(variant.marker)
  return seeded
}

type Trigger = {
  readonly name: string
  /** Runs before the reference snapshot is taken. */
  readonly move?: (page: Page) => Promise<void>
  readonly apply: (page: Page) => Promise<Page>
  readonly skipped: readonly string[]
}

// The persistence attribute can still read `saved` for a change made while a flush was
// running, so wait out two of the host's 5 s autosave intervals before trusting it.
const autosaved = async (page: Page): Promise<void> => {
  await page.waitForTimeout(12_000)
  await saved(page)
}

const TRIGGERS: readonly Trigger[] = [
  { name: 'manual save', skipped: [], apply: async (page) => { await callQa(page, 'persistence.flush'); await saved(page); return reopen(page) } },
  { name: 'autosave', skipped: [], move: autosaved, apply: reopen },
  { name: 'reload', skipped: [], apply: reopen },
  { name: 'tab close', skipped: [], apply: async (page) => {
    const url = page.url()
    const context = page.context()
    await page.close({ runBeforeUnload: true })
    const next = await context.newPage()
    await next.goto(url)
    await running(next)
    return next
  } },
  {
    name: 'dimension travel',
    // The portal fixture respawns the player, and the seeded mobs stay in the overworld.
    skipped: ['health', 'entities'],
    // Save the seeded state first, so that only the crossing is left for the autosave to pick up.
    move: async (page) => {
      await callQa(page, 'persistence.flush')
      await saved(page)
      await callQa(page, 'gameplay.seedPortalEncounter')
      await expect.poll(async () => (await snapshot(page)).dimension, { timeout: 120_000 }).toBe('nether')
      await autosaved(page)
    },
    apply: reopen,
  },
]

test('M-03 saved state survives every save trigger', { tag: ['@catalog:t2/M-03'] }, async ({ context }) => {
  await autoStartSessions(context)
  const defects: string[] = []
  let checked = 0
  for (const variant of VARIANTS) {
    const otherItems = VARIANTS.filter((other) => other !== variant).map((other): string => other.item)
    for (const { name, move, apply, skipped } of TRIGGERS) {
      const label = `${name} (${variant.name})`
      const items = ITEMS.filter(([item]) => !otherItems.includes(item) && !skipped.includes(item))
      const health = !skipped.includes('health')
      const page = await context.newPage()
      checked += items.length + (health ? 1 : 0)
      try {
        await boot(page, `catalog-s11-m03-${name.replace(' ', '-')}-${variant.name}`)
        const seeded = await seed(page, variant)
        await move?.(page)
        const before = await snapshot(page)
        const after = await apply(page)
        const restored = await snapshot(after)
        for (const [item, read] of items) {
          const want = JSON.stringify(read(before, seeded))
          const got = JSON.stringify(read(restored, seeded))
          if (want !== got) defects.push(`${item} lost on ${label}: ${want.slice(0, 80)} -> ${got.slice(0, 80)}`)
        }
        // Health may regenerate while the game runs; a lost value comes back full.
        const [was, is] = [before.vitals.healthPoints, restored.vitals.healthPoints]
        if (health && (is < was || is > was + 4)) defects.push(`health lost on ${label}: ${String(was)} -> ${String(is)}`)
        await after.close()
      } catch (error) {
        defects.push(`${label} at ${context.pages().at(-1)?.url() ?? 'no page'}: ${stripVTControlCharacters(String(error)).replace(/\s+/g, ' ').slice(0, 300)}`)
        if (!page.isClosed()) await page.close()
      }
    }
  }
  conclude(checked, defects, 'hunger, XP, time of day, furnace, crops')
})

type Damage = 'truncated' | 'tampered'

/** Rewrites every stored session record; returns how many were changed. */
const damageSaves = (page: Page, damage: Damage): Promise<number> => page.evaluate((mode) => new Promise<number>((resolve, reject) => {
  const open = indexedDB.open('tsumiki-lands')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const transaction = open.result.transaction('saves', 'readwrite')
    const store = transaction.objectStore('saves')
    let changed = 0
    const spoil = (value: unknown): unknown => {
      if (typeof value === 'string') return mode === 'truncated' ? value.slice(0, Math.floor(value.length / 2)) : value.replace(/\d/g, '9')
      if (value instanceof Uint8Array) return mode === 'truncated' ? value.slice(0, Math.floor(value.length / 2)) : value.map((byte) => byte ^ 0x5a)
      if (Array.isArray(value)) return mode === 'truncated' ? value.slice(0, Math.floor(value.length / 2)) : value.map(spoil)
      if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === 'key' ? entry : spoil(entry)]))
      }
      return typeof value === 'number' && mode === 'tampered' ? -1 : value
    }
    const cursor = store.openCursor()
    cursor.onsuccess = () => {
      const row = cursor.result
      if (row === null) return
      row.update(spoil(row.value))
      changed += 1
      row.continue()
    }
    transaction.oncomplete = () => { open.result.close(); resolve(changed) }
    transaction.onerror = () => reject(transaction.error)
  }
}), damage)

test('X-09 damaged save data does not crash the page', { tag: ['@catalog:t3/X-09'] }, async ({ browser, baseURL }) => {
  const defects: string[] = []
  for (const damage of ['truncated', 'tampered'] as const) {
    const context = await browser.newContext({ baseURL: baseURL! })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    try {
      await boot(page, `catalog-s11-x09-${damage}`)
      await seed(page, VARIANTS[1])
      await callQa(page, 'persistence.flush')
      await saved(page)
      const url = page.url()
      // A static same-origin document, so no running game writes over the damage.
      await page.route('**/__catalog__/blank', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' }))
      await page.goto('/__catalog__/blank')
      expect(await damageSaves(page, damage)).toBeGreaterThan(0)
      await page.goto(url)
      // Either a running session or a stated boot failure; a hang or an uncaught error is a defect.
      await expect(body(page)).toHaveAttribute('data-mc-compose-boot', /^(running|failed)$/, { timeout: 120_000 })
      if (errors.length > 0) defects.push(`${damage}: uncaught ${errors[0]!}`)
    } catch (error) {
      defects.push(`${damage}: ${String(error).split('\n')[0]!}`)
    }
    await context.close()
  }
  conclude(2, defects, 'whether a damaged save that still loads is reported, old save versions, per-item and per-trigger damage')
})
