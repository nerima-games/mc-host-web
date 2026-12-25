import type { SavedExpectation, StoredRecord } from '../apps/web/entrypoints/inspect-saved-session'
import type { Page } from '@playwright/test'

const ZERO = 0
const ONE = 1
const BINARY_TAG = '__perf_uint8array__'

// The snapshot and the records come from the page, so each is checked before use.
const property = (value: unknown, key: string): unknown => {
  if (typeof value !== 'object' || value === null) { return null }
  return Reflect.get(value, key)
}

// A key that is gone means the shape changed, which is not damage to the save.
const required = (value: unknown, key: string): unknown => {
  if (typeof value !== 'object' || value === null || !(key in value)) { throw new Error(`the page data has no ${key}`) }
  return Reflect.get(value, key)
}

const finite = (value: unknown, key: string): number => {
  const entry = property(value, key)
  if (typeof entry !== 'number' || !Number.isFinite(entry)) { throw new Error(`the snapshot has no number ${key}`) }
  return entry
}

const decodePose = (pose: unknown): SavedExpectation['pose'] => {
  const feet = property(pose, 'feetPosition')
  return {
    feetPosition: { 'x': finite(feet, 'x'), 'y': finite(feet, 'y'), 'z': finite(feet, 'z') },
    pitchRadians: finite(pose, 'pitchRadians'),
    yawRadians: finite(pose, 'yawRadians'),
  }
}

const decodeExpectation = (value: unknown): SavedExpectation => {
  const dimension = property(value, 'dimension')
  const inventory = property(value, 'inventory')
  const slots = property(inventory, 'slots')
  if (typeof dimension !== 'string' || !Array.isArray(slots)) { throw new Error('the gameplay snapshot is not readable') }
  return {
    dimension,
    inventory: { durability: required(inventory, 'durability'), equipment: required(inventory, 'equipment'), slots },
    pose: decodePose(property(value, 'pose')),
  }
}

const SCREEN_LIMIT_MS = 60_000
const PAUSE_ATTEMPTS = 5
const SCREEN_GAP_MS = 500

/**
 * Brings the pause screen up from wherever the walk ended: a dead player has to
 * respawn and an open inventory has to close before Escape can pause.
 */
const openPause = async (page: Page, attempts: number): Promise<void> => {
  if (attempts <= ZERO || await page.locator('[data-pause-action="save-and-quit"]').isVisible()) { return }
  const respawn = page.locator('[data-mx-ui="respawn"]')
  if (await respawn.isVisible()) {
    await respawn.click({ timeout: SCREEN_LIMIT_MS })
  } else if (await page.locator('body[data-inventory-open="true"]').count() > ZERO) {
    await page.keyboard.press('KeyE')
  } else {
    await page.keyboard.press('Escape')
  }
  await page.waitForTimeout(SCREEN_GAP_MS)
  await openPause(page, attempts - ONE)
}

/** Pauses the game and reads, through a read-only command, what the save has to hold. */
export const pauseAndReadExpectation = async (page: Page): Promise<SavedExpectation> => {
  await openPause(page, PAUSE_ATTEMPTS)
  await page.locator('[data-pause-action="save-and-quit"]').waitFor({ timeout: SCREEN_LIMIT_MS })
  const value = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ value?: unknown }> }
    return (await qa.dispatch('gameplay', 'snapshot', null)).value
  })
  return decodeExpectation(value)
}

/** Leaves the game the way a player does and waits for the title screen. */
export const saveAndQuit = async (page: Page): Promise<void> => {
  await page.locator('[data-pause-action="save-and-quit"]').click()
  await page.locator('[data-testid="btn-S01-primary"]').waitFor({ timeout: SCREEN_LIMIT_MS })
}

const decodeRecord = (value: unknown): StoredRecord => {
  const key = property(value, 'key')
  if (typeof key !== 'string') { throw new Error('a stored record has no key') }
  return { envelope: required(value, 'envelope'), key }
}

const revive = (_key: string, value: unknown): unknown => {
  const encoded = property(value, BINARY_TAG)
  if (typeof encoded !== 'string') { return value }
  return Uint8Array.from(Buffer.from(encoded, 'base64'))
}

export const reviveRecords = (text: string): ReadonlyArray<StoredRecord> => {
  const records: unknown = JSON.parse(text, revive)
  if (!Array.isArray(records)) { throw new Error('the stored records are not a list') }
  return records.map(decodeRecord)
}

/** Copies every record out of the page; chunk payloads hold byte arrays, which JSON alone would mangle. */
export const readStoredRecords = async (page: Page, database: { readonly name: string; readonly store: string }): Promise<ReadonlyArray<StoredRecord>> =>
  reviveRecords(await page.evaluate(async ({ name, store, tag }) => {
    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.addEventListener('success', () => { resolve(request.result) })
      request.addEventListener('error', () => { reject(request.error) })
    })
    const records = await new Promise<Array<unknown>>((resolve, reject) => {
      const request = opened.transaction(store, 'readonly').objectStore(store).getAll()
      request.addEventListener('success', () => { resolve(request.result) })
      request.addEventListener('error', () => { reject(request.error) })
    })
    opened.close()
    return JSON.stringify(records, (_key, value: unknown) => {
      if (value instanceof Uint8Array) { return { [tag]: btoa(Array.from(value, (byte) => String.fromCodePoint(byte)).join('')) } }
      return value
    })
  }, { ...database, tag: BINARY_TAG }))
