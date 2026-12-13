import { defineConfig } from '@playwright/test'
import config from './playwright.config'

const pageUrl = process.env['LIVE_PAGE_URL']
if (pageUrl === undefined || pageUrl.length === 0) throw new Error('LIVE_PAGE_URL is required: the published Pages URL')

// Reads the published site only; no server is started and nothing is written to it.
export default defineConfig({
  ...config,
  testDir: './scripts',
  testMatch: 'pages-smoke.e2e.ts',
  webServer: undefined,
  use: { ...config.use, baseURL: new URL(pageUrl).origin },
})
