import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test'

import config, { E2E_DEBUG_BASE_URL } from './playwright.config'

type Use = NonNullable<PlaywrightTestConfig['use']>

/** One engine's projects. The debug specs need a server of their own, as in the gate. */
const engine = (name: string, use: Use): NonNullable<PlaywrightTestConfig['projects']> => [
  { name, testMatch: '**/*.e2e.ts', use },
  { name: `${name}-debug`, testMatch: '**/*.debug.ts', use: { ...use, baseURL: E2E_DEBUG_BASE_URL } },
]

// Runs the gating browser specs where the gate does not run them: in the other two
// engines, and in Chromium while something else keeps the machine busy. The S15
// catalog executor starts it; timeouts and retries are the gate's own.
export default defineConfig({
  ...config,
  reporter: [['json', { outputFile: process.env['MATRIX_REPORT'] ?? 'test-results/matrix.json' }]],
  outputDir: process.env['MATRIX_OUTPUT'] ?? 'test-results/matrix',
  projects: [
    ...engine('chromium', { ...devices['Desktop Chrome'] }),
    ...engine('firefox', {
      ...devices['Desktop Firefox'],
      // On Linux, Firefox refuses WebGL2 without a display, so it opens a window where there is one.
      launchOptions: { args: [], headless: process.env['DISPLAY'] === undefined, firefoxUserPrefs: { 'media.volume_scale': '0.0' } },
    }),
    ...engine('webkit', { ...devices['Desktop Safari'], launchOptions: { args: [] } }),
  ],
})
