import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defineConfig, devices } from '@playwright/test'

import config, { E2E_DEBUG_BASE_URL, E2E_DEBUG_PORT, E2E_MULTIPLAYER_PORT } from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './e2e/screens',
  testMatch: '**/*.screens.ts',
  outputDir: 'test-results/s3-cap',
  reporter: [['list'], ['json', { outputFile: 'test-results/s3-cap-report.json' }]],
  use: { ...config.use, baseURL: E2E_DEBUG_BASE_URL, deviceScaleFactor: 1 },
  projects: [{ name: 'chromium-screens', use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 } }],
  webServer: [{
    command: `pnpm exec vite --mode screens-debug --host 127.0.0.1 --port ${String(E2E_DEBUG_PORT)} --strictPort`,
    url: E2E_DEBUG_BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  }, {
    command: `corepack pnpm exec mc-server --port ${String(E2E_MULTIPLAYER_PORT)} --state-file ${JSON.stringify(join(tmpdir(), `mc-host-web-e2e-${String(E2E_MULTIPLAYER_PORT)}-${String(process.pid)}.json`))}`,
    url: `http://127.0.0.1:${String(E2E_MULTIPLAYER_PORT)}/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  }],
})
