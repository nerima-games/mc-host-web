import { expect, test } from '@playwright/test'
import { E2E_DEV_BASE_URL } from '../playwright.config'

test('measures complete journal writes for 1, 25 and 100 fixture chunks', async ({ page, browserName }) => {
  await page.goto(`${E2E_DEV_BASE_URL}/@vite/client`)
  const samples = await page.evaluate(async () => {
    const modulePath = '/e2e/journal-write-probe.ts'
    const probe = await import(/* @vite-ignore */ modulePath) as typeof import('./journal-write-probe')
    return probe.measureJournalWrites()
  })
  console.log(JSON.stringify({ browser: browserName, fixture: 'uniform archived chunks; no resident chunks or active frame', samples }))
  expect(samples).toHaveLength(9)
  expect(samples.every((sample) => sample.error === null)).toBe(true)
  expect(samples.filter((sample) => sample.count === 25).every((sample) => sample.millis !== null && sample.millis <= 100)).toBe(true)
})
