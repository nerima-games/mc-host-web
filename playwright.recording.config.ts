import { defineConfig, devices } from '@playwright/test'

import config, { E2E_DEBUG_BASE_URL, E2E_DEBUG_PORT } from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: 'nightly/**/*.recording.ts',
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/recording.json' }]],
  projects: [{ name: 'chromium-recording', use: { ...devices['Desktop Chrome'], channel: 'chromium', baseURL: E2E_DEBUG_BASE_URL } }],
  webServer: [{
    command: `corepack pnpm exec vite --mode screens-debug --host 127.0.0.1 --port ${String(E2E_DEBUG_PORT)} --strictPort`,
    url: E2E_DEBUG_BASE_URL,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  }],
})
