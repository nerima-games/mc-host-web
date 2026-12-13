import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import config from './playwright.config'

const pageUrl = process.env['LIVE_PAGE_URL']
if (pageUrl === undefined || pageUrl.length === 0) throw new Error('LIVE_PAGE_URL is required: the published Pages URL')

// Reads the published site only; no server is started and nothing is written to it.
const live: PlaywrightTestConfig = defineConfig({
  ...config,
  testDir: './scripts',
  testMatch: 'pages-smoke.e2e.ts',
  webServer: [],
  // A smoke that passes only on a retry is a flaky pass; the published site's verdict counts the first failure.
  retries: 0,
  use: { ...config.use, baseURL: new URL(pageUrl).origin },
})

export default live
