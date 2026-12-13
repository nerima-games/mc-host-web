import { defineConfig, devices } from '@playwright/test'

import config, { E2E_BASE_URL, E2E_PORT } from './playwright.config'

// testDir stays `./e2e` so the JSON report's `file` is relative to it, the way
// scripts/status/playwright-to-status.ts builds `testRef` (`e2e/<file>`).
export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: 'nightly/**/*.nightly.ts',
  // One spec is one stage of a journey; the longest may take 10 minutes (50 §3).
  timeout: 15 * 60_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/nightly.json' }]],
  projects: [{ name: 'chromium-nightly', use: { ...devices['Desktop Chrome'], channel: 'chromium' } }],
  webServer: [
    {
      command: `corepack pnpm build:web && corepack pnpm exec vite preview --host 127.0.0.1 --port ${String(E2E_PORT)} --strictPort`,
      url: E2E_BASE_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
})
