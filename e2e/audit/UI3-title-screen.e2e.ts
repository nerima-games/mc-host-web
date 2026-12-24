import { expect, test } from '@playwright/test'

import { titleSettingsButton } from '../helpers/title'

test('the title shows its logo, background and menu without scrolling', { tag: '@audit:UI3/title-screen' }, async ({ page }, testInfo) => {
  await page.goto('/')
  const title = page.locator('[data-screen="S01"]')
  await expect(title).toHaveAttribute('data-screen-state', 'firstRun')
  const logo = title.getByRole('heading', { level: 1, name: 'ツミキの大地', exact: true })
  await expect(logo).toHaveCSS('font-family', /DotGothic16/u)
  await expect(title).toHaveCSS('background-image', /linear-gradient/u)

  const primary = title.getByTestId('btn-S01-primary')
  await expect(primary).toHaveText('新しいワールド')
  await expect(primary).toBeFocused()
  const menu = [
    title.getByRole('button', { name: 'ワールド一覧', exact: true }),
    title.getByRole('button', { name: 'マルチプレイ', exact: true }),
    titleSettingsButton(page),
  ]
  for (const element of [logo, primary, ...menu]) await expect(element).toBeInViewport({ ratio: 1 })

  const topOf = async (element: typeof logo): Promise<number> => (await element.boundingBox())!.y
  expect(await topOf(logo)).toBeLessThan(await topOf(primary))
  const rows = await Promise.all(menu.map(topOf))
  expect(new Set(rows).size).toBe(1)
  expect(await topOf(primary)).toBeLessThan(rows[0]!)

  expect(await page.evaluate(() => window.__NERIMA_GAMES_QA__)).toBeUndefined()
  testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
})
