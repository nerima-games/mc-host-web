import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './scripts',
  testMatch: 'pages-smoke.e2e.ts',
  webServer: {
    command: 'python3 -m http.server 4183 --bind 127.0.0.1 --directory pages-smoke-site',
    url: 'http://127.0.0.1:4183/mc-host-web/',
    reuseExistingServer: false,
    timeout: 60_000,
  },
  use: { ...config.use, baseURL: 'http://127.0.0.1:4183' },
})
