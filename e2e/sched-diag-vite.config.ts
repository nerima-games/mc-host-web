import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import base from '../vite.config'

const config: UserConfig = mergeConfig(base as UserConfig, defineConfig({
  plugins: [{
    name: 'sched-diag-frame-mark',
    transform(source, id) {
      if (!id.endsWith('/apps/web/entrypoints/host-frame.ts')) return
      const target = 'context.frameBoundary.frame(Effect.gen(function* () {'
      if (source.split(target).length !== 2) throw new Error('frame entry point is not unique')
      return source.replace(target, `${target}\n    globalThis.__s04FrameMark?.();`)
    },
  }],
}))

export default config
