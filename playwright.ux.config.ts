import { defineConfig, devices } from '@playwright/test'

import config, { E2E_BASE_URL, E2E_PORT } from './playwright.config'

// Runs the `@measured` UX specs, which exist to put a measured value in the CI
// status and may fail where the product lacks the behaviour. The gating shards
// skip them (`grepInvert` on `chromium-real-input`), and ci.yaml runs this config
// in its own job so those failures do not turn the workflow red.
export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: 'ux/**/*.e2e.ts',
  grep: /@measured/,
  reporter: [['list'], ['json', { outputFile: 'test-results/ux-measured.json' }]],
  projects: [{ name: 'chromium-ux-measured', use: { ...devices['Desktop Chrome'], channel: 'chromium' } }],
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
