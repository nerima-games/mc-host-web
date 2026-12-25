import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test'

import config from './playwright.config'

type Use = NonNullable<PlaywrightTestConfig['use']>

/**
 * The gate's tests that only Chromium can run, titled with the describe blocks around them. The other two
 * engines leave out these tests and no others: `test/matrix-exclusions.test.ts` checks it.
 */
export const CHROMIUM_ONLY: ReadonlyArray<{ readonly file: string; readonly title: string; readonly reason: string }> = [
  {
    file: 'save-forward.debug.ts',
    title: 'moving into new chunks keeps the heap bounded and keeps edits',
    reason: 'measures the heap through the Chrome DevTools Protocol',
  },
  ...[
    'performance QA reads heap and completes a relative teleport',
    'performance observations reads a ready ring, real input and a teleport, and rejects synthetic input',
    'performance observations the soak driver walks towards its waypoint and its save inspection accepts a sound world',
  ].map((title) => ({ file: 'perf-debug.debug.ts', title, reason: 'the file asks for the full Chromium' })),
  {
    file: 'teleport-readiness.debug.ts',
    title: 'every column in view distance is ready after each 200-block teleport',
    reason: 'the file asks for the full Chromium',
  },
  {
    file: 'touch-controls.e2e.ts',
    title: 'touch input surface moves, looks, follows overlays, and clears interrupted holds',
    reason: 'sends touches through the Chrome DevTools Protocol',
  },
  ...[
    'desktop 1280x720 sustains an interactive frame rate',
    'touch mobile 390x844 sustains an interactive frame rate',
  ].map((title) => ({ file: 'performance-budget.e2e.ts', title: `browser performance budget ${title}`, reason: 'reads performance.memory' })),
]

const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Playwright matches against the project, the file, the describe blocks, the title and the tags, in that order.
const chromiumOnly = CHROMIUM_ONLY.map(({ file, title }) => new RegExp(` ${literally(file)} ${literally(title)}( @|$)`))

const gate = config.projects ?? []

/** The gate's projects, with what each selects and leaves out, in another engine. */
const engine = (name: string, use: Use): NonNullable<PlaywrightTestConfig['projects']> => gate.map((project) => ({
  ...project,
  name: (project.name ?? '').replace(/^chromium/, name),
  grepInvert: [project.grepInvert ?? [], chromiumOnly].flat(),
  use: project.use?.baseURL === undefined ? use : { ...use, baseURL: project.use.baseURL },
}))

// Runs the gating browser specs where the gate does not run them: in the other two
// engines, and in Chromium while something else keeps the machine busy. The S15
// catalog executor starts it; timeouts and retries are the gate's own.
const matrix: ReturnType<typeof defineConfig> = defineConfig({
  ...config,
  reporter: [['json', { outputFile: process.env['MATRIX_REPORT'] ?? 'test-results/matrix.json' }]],
  outputDir: process.env['MATRIX_OUTPUT'] ?? 'test-results/matrix',
  projects: [
    ...gate,
    ...engine('firefox', {
      ...devices['Desktop Firefox'],
      // On Linux, Firefox refuses WebGL2 without a display, so it opens a window where there is one.
      launchOptions: { args: [], headless: process.env['DISPLAY'] === undefined, firefoxUserPrefs: { 'media.volume_scale': '0.0' } },
    }),
    ...engine('webkit', { ...devices['Desktop Safari'], launchOptions: { args: [] } }),
  ],
})

export default matrix
