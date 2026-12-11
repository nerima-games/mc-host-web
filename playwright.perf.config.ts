/**
 * T0 performance and soak measurement (DoD-5 R1-R5, DoD-7 R6).
 *
 * Deliberately separate from playwright.config.ts: its testMatch is
 * `**\/*.e2e.ts`, this one is `**\/*.perf.ts`, so neither suite picks up the
 * other's files and CI shards never run a measurement. The launch flags are the
 * e2e ones (ANGLE over SwiftShader) plus the three a measurement needs:
 * no frame-rate limit or vsync, so fps is not capped at the display rate; a
 * precise `performance.memory`; and `gc()` so heap readings exclude garbage.
 */
import { createHash } from 'node:crypto'

import { defineConfig, devices } from '@playwright/test'

process.env['PLAYWRIGHT_USE_SWIFTSHADER'] = '1'

const derivedPort = (): number => {
  const digest = createHash('sha256').update(`${process.cwd()}:perf`).digest()
  return 20_000 + (digest.readUInt32BE(0) % 20_000)
}

export const PERF_PORT: number = Number(process.env['PERF_PORT'] ?? derivedPort())
const baseURL = `http://127.0.0.1:${String(PERF_PORT)}`
const soakSeconds = Number(process.env['PERF_SOAK_SECONDS'] ?? 600)

const config: ReturnType<typeof defineConfig> = defineConfig({
  testDir: './perf',
  testMatch: '**/*.perf.ts',
  globalSetup: './perf/global-setup.ts',
  // Soak runs for its whole duration plus the pre/post checks.
  timeout: (soakSeconds + 600) * 1000,
  retries: 0,
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['json', { outputFile: 'test-results/perf/playwright.json' }]],
  use: {
    baseURL,
    viewport: { width: 1280, height: 720 },
    launchOptions: {
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-webgl',
        '--enable-webgl2',
        '--ignore-gpu-blocklist',
        '--enable-unsafe-swiftshader',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-frame-rate-limit',
        '--disable-gpu-vsync',
        '--enable-precise-memory-info',
        '--js-flags=--expose-gc',
      ],
    },
  },
  projects: [{ name: 'chromium-perf', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `PERF_PORT=${String(PERF_PORT)} corepack pnpm perf:serve`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})

export default config
