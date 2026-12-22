import base, { E2E_BASE_URL, E2E_PORT } from './playwright.config'

const project = base.projects!.find((item) => item.name === 'chromium-webgl')!
const launchOptions = project.use?.launchOptions ?? base.use?.launchOptions
const metal = process.env['SMOKE_METAL'] === '1'
export default {
  ...base,
  testMatch: '**/smoke-ablation.e2e.ts',
  projects: [{
    ...project,
    use: {
      ...project.use,
      deviceScaleFactor: process.env['SMOKE_ABLATION'] === 'small' ? 0.5 : 1,
      ...(metal ? { launchOptions: { ...launchOptions, args: launchOptions?.args?.filter((arg) => arg !== '--use-angle=swiftshader').concat('--use-angle=metal') } } : {}),
    },
  }],
  webServer: [{
    command: `pnpm exec vite preview --host 127.0.0.1 --port ${String(E2E_PORT)} --strictPort`,
    url: E2E_BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
  }],
}
