import { expect, type Locator, type Page } from '@playwright/test'

/**
 * The seed the multiplayer servers in these tests run on. A saved world with the same seed keeps
 * the chunks a test edited; a server on any other seed replaces them.
 */
export const HOST_WORLD_SEED = 20_260_728

const DIFFICULTY_LABEL = { peaceful: 'ピースフル', easy: 'イージー', normal: 'ノーマル', hard: 'ハード' } as const

export type NewWorld = {
  readonly name: string
  readonly mode?: 'survival' | 'creative'
  readonly difficulty?: keyof typeof DIFFICULTY_LABEL
  /** Left empty, the title screen draws a random seed. */
  readonly seed?: number
}

const MODE_LABEL = { survival: /^サバイバル/u, creative: /^クリエイティブ/u } as const

const titleButton = (page: Page, name: string | RegExp): Locator =>
  page.locator('[data-screen="S01"]').getByRole('button', { name, exact: true })

export const titleSettingsButton = (page: Page): Locator => titleButton(page, /^(設定|Settings)$/u)

/** Creates a world from S01 through S02 and returns once its page has replaced the title screen. */
export const createWorldFromTitle = async (page: Page, { name, mode = 'survival', difficulty = 'normal', seed }: NewWorld): Promise<void> => {
  await titleButton(page, '新しいワールド').click()
  const form = page.locator('[data-screen="S02"]')
  await form.getByTestId('input-S02-name').fill(name)
  const choice = form.getByRole('radio', { name: MODE_LABEL[mode] })
  if (mode !== 'survival') await choice.click()
  await expect(choice).toHaveAttribute('aria-checked', 'true')
  const level = form.getByRole('radio', { name: DIFFICULTY_LABEL[difficulty], exact: true })
  if (difficulty !== 'normal') await level.click()
  await expect(level).toHaveAttribute('aria-checked', 'true')
  if (seed !== undefined) {
    await form.locator('details > summary').click()
    await form.getByTestId('input-S02-seed').fill(String(seed))
  }
  await form.getByTestId('btn-S02-create').click()
  // The title screen also reports `running`, so callers must not look at the page before it leaves.
  await page.waitForURL(/\?session=/u, { waitUntil: 'commit' })
}

export const openWorldList = async (page: Page): Promise<void> => {
  await titleButton(page, 'ワールド一覧').click()
  await expect(page.locator('[data-screen="S03"]')).toBeVisible()
}

export const worldRow = (page: Page, name: string): Locator =>
  page.locator('[data-screen="S03"] article').filter({ has: page.getByRole('heading', { name, exact: true }) })

export const playWorld = (row: Locator): Promise<void> => row.getByRole('button', { name: /遊ぶ$/u }).click()

/** Opens the menu of the row and presses Delete, which asks for the name of the world. */
export const askToDeleteWorld = async (row: Locator): Promise<void> => {
  await row.getByRole('button', { name: 'その他', exact: true }).click()
  await row.getByRole('button', { name: '削除する', exact: true }).click()
}
