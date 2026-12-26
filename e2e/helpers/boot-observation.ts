import type { Page } from '@playwright/test'

export const observeBoot = async (page: Page): Promise<void> => {
  page.on('console', (message) => {
    if (message.text().startsWith('BOOT_OBSERVATION ')) console.log(message.text())
  })
  await page.addInitScript(() => {
    let previous = ''
    const record = (): void => {
      const body = document.body
      if (body === null) return
      const value = JSON.stringify({
        boot: body.getAttribute('data-mc-compose-boot'),
        stages: body.getAttribute('data-stage-count'),
        progress: document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
        start: document.querySelector('[data-testid="btn-S04-start"]') !== null,
      })
      if (value === previous) return
      previous = value
      console.log(`BOOT_OBSERVATION ${Math.round(performance.now())} ${value}`)
    }
    new MutationObserver(record).observe(document, { attributes: true, childList: true, subtree: true })
    record()
  })
}
