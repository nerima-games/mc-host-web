/** The browser final gate resolves the same published packages consumers use. */
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import manifest from './package.json' with { type: 'json' }

/**
 * GitHub Pages serves the site under `/mc-host-web/`, while the e2e preview and
 * dev servers serve it at `/`. Only the deploy workflow sets this variable.
 */
const pagesBase = process.env['PAGES_BASE_PATH']

const resolveBase = (): string => {
  const base = pagesBase ?? '/'
  if (!/^\/(?:[A-Za-z0-9._-]+\/)*$/u.test(base)) {
    throw new Error(`PAGES_BASE_PATH must start and end with "/", got "${base}"`)
  }
  return base
}

const notFoundPage = (base: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Page not found</title>
  </head>
  <body>
    <h1>Page not found</h1>
    <p><a href="${base}">Back to the game</a></p>
  </body>
</html>
`

/**
 * GitHub Pages answers unknown paths with `404.html` at whatever depth was
 * requested, so its link must be absolute. `.nojekyll` keeps Pages from
 * dropping files whose names start with `_`.
 */
const pagesStaticFiles = (): Plugin => ({
  name: 'pages-static-files',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: '404.html', source: notFoundPage(this.environment.config.base) })
    this.emitFile({ type: 'asset', fileName: '.nojekyll', source: '' })
  },
})

const config: ReturnType<typeof defineConfig> = defineConfig(({ mode }) => ({
  define: { __APP_VERSION__: JSON.stringify(manifest.version), __SCREENS_DEBUG__: JSON.stringify(mode === 'screens-debug'), __PERF_DEBUG__: JSON.stringify(mode === 'perf-debug') },
  base: resolveBase(),
  plugins: [pagesStaticFiles()],
  server: {
    port: 5181,
    strictPort: true,
    host: '127.0.0.1',
  },
  resolve: {
    // Context.Tag identity requires one shared Effect installation.
    dedupe: ['effect'],
  },
  build: {
    target: 'es2024',
    outDir: 'dist/web',
    // The deployed site would ship ~20 MB of maps that count against the Pages
    // size budget; e2e and local builds keep them.
    sourcemap: pagesBase === undefined,
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
      },
      output: {
        // Keep the verified Three.js boundary only; a generic vendor group
        // caused an ESM interop failure in the browser startup bundle.
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /node_modules[\\/]three[\\/]/,
              priority: 3,
              minSize: 128 * 1024,
            },
          ],
        },
      },
    },
  },
  clearScreen: false,
}))

export default config
