import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import base from '../vite.config'

const replaceOnce = (source: string, target: string, replacement: string): string => {
  if (source.split(target).length !== 2) throw new Error(`scheduler diagnostic target is not unique: ${target}`)
  return source.replace(target, replacement)
}

const config: UserConfig = mergeConfig(base as UserConfig, defineConfig({
  plugins: [{
    name: 'frame-scheduler-diagnostic',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/apps/web/browser-preview.ts')) return
      source = `import { makeFrameScheduler } from '/e2e/scheduler-diagnostic.js'\n${source}`
      source = replaceOnce(source, '      const scheduler = options.scheduler ?? browserScheduler()',
        '      const scheduler = options.scheduler ?? browserScheduler()\n      const diagnostic = makeFrameScheduler(registerCleanup)')
      source = replaceOnce(source, 'Effect.runFork(runFrame(MonotonicTimeSecs(timestamp / 1_000)))',
        'Effect.runFork(diagnostic.frame(runFrame(MonotonicTimeSecs(timestamp / 1_000))), { scheduler: diagnostic.scheduler })')
      source += `\nif (sessionStorage.getItem('s04-scheduler-probe') === '1') globalThis.__s04PreviewTest = { makeBrowserPreview, Effect }\n`
      return source
    },
  }],
}))

export default config
