import { expect, test } from '@playwright/test'

test('reports the localStorage capacity in 100,000 character steps', async ({ page }) => {
  await page.goto('/@vite/client')
  const result = await page.evaluate(() => {
    localStorage.clear()
    const step = 'x'.repeat(100_000)
    let count = 0
    try {
      for (; count < 1_000; count += 1) localStorage.setItem(`quota-${String(count)}`, step)
    } catch (error: unknown) {
      if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error
      return { characters: count * step.length, bounded: false }
    }
    return { characters: count * step.length, bounded: true }
  })
  console.log(`JOURNAL_QUOTA ${test.info().project.name} ${JSON.stringify(result)}`)
  expect(result.characters).toBeGreaterThan(0)
  expect(result.bounded).toBe(false)
})
