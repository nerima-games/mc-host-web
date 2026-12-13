import { defineConfig, devices } from '@playwright/test'

import config, { E2E_BASE_URL, E2E_PORT } from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: 'catalog/exec/**/*.catalog.ts',
  timeout: 15 * 60_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/catalog.json' }]],
  projects: [{ name: 'chromium-catalog', use: { ...devices['Desktop Chrome'], channel: 'chromium' } }],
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
