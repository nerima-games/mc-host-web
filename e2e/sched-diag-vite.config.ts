import { defineConfig, mergeConfig, type UserConfig } from 'vite'
import base from '../vite.config'

const config: UserConfig = mergeConfig(base as UserConfig, defineConfig({
  plugins: [{
    name: 'sched-diag-frame-mark',
    transform(source, id) {
      if (!id.endsWith('/apps/web/main.ts')) return
      const target = 'return runHostSessionFrame({'
      if (source.split(target).length !== 2) throw new Error('frame entry point is not unique')
      return source.replace(target, 'globalThis.__s04FrameMark?.();\n    return runHostSessionFrame({')
    },
  }],
}))

export default config
