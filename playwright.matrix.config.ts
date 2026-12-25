import { defineConfig, devices } from '@playwright/test'

import config from './playwright.config'

// Runs the gating browser specs where the gate does not run them: in the other two
// engines, and in Chromium while something else keeps the machine busy. The S15
// catalog executor starts it; timeouts and retries are the gate's own.
export default defineConfig({
  ...config,
  testMatch: '*.e2e.ts',
  reporter: [['json', { outputFile: process.env['MATRIX_REPORT'] ?? 'test-results/matrix.json' }]],
  outputDir: process.env['MATRIX_OUTPUT'] ?? 'test-results/matrix',
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        // On Linux, Firefox refuses WebGL2 without a display, so it opens a window where there is one.
        launchOptions: { args: [], headless: process.env['DISPLAY'] === undefined, firefoxUserPrefs: { 'media.volume_scale': '0.0' } },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], launchOptions: { args: [] } } },
  ],
})
