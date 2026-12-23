import { fileURLToPath } from 'node:url'

import { devices } from '@playwright/test'

import base from '../../playwright.config'

const ignored = ['ux/**', 'drivers/**', 'nightly/**', 'release/**', 'catalog/**']
export default {
  ...base,
  testDir: '../../e2e',
  retries: 0,
  outputDir: '../../diag-out/results',
  reporter: [['list'], ['json', { outputFile: `../../diag-out/${process.env['DIAG_NAME'] ?? 'e2e'}.json` }]],
  webServer: [base.webServer ?? []].flat().map((server) => ({ ...server, cwd: fileURLToPath(new URL('../..', import.meta.url)) })),
  projects: [
    { name: 'shell', testIgnore: ignored, use: { ...devices['Desktop Chrome'] } },
    { name: 'full', testIgnore: ignored, use: { ...devices['Desktop Chrome'], channel: 'chromium' } },
  ],
}
