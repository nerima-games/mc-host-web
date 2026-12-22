import base, { E2E_BASE_URL, E2E_PORT } from './playwright.config'

export default {
  ...base,
  testMatch: '**/smoke-profile.e2e.ts',
  projects: base.projects?.filter((project) => project.name === 'chromium-webgl'),
  webServer: [{
    command: `pnpm exec vite preview --host 127.0.0.1 --port ${String(E2E_PORT)} --strictPort`,
    url: E2E_BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
  }],
}
