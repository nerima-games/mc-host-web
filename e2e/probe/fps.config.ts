import { defineConfig, devices } from '@playwright/test'
import base from '../../playwright.config'

const server = (variant: string, port: number) => ({
  command: `corepack pnpm exec vite preview --outDir /tmp/dist-${variant} --host 127.0.0.1 --port ${String(port)} --strictPort`,
  url: `http://127.0.0.1:${String(port)}`,
  reuseExistingServer: false,
})

export default defineConfig({
  testDir: '.',
  testMatch: '*.probe.ts',
  timeout: 1_200_000,
  workers: 1,
  reporter: 'list',
  use: base.use!,
  projects: [{ name: 'chromium-webgl', use: { ...devices['Desktop Chrome'] } }],
  webServer: [server('land', 4301), server('origin', 4302)],
})
