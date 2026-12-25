import { execFileSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { CHROMIUM_ONLY } from '../playwright.matrix.config'

type Suite = {
  readonly title: string
  readonly specs?: ReadonlyArray<{ readonly title: string; readonly tests: ReadonlyArray<{ readonly projectName: string }> }>
  readonly suites?: ReadonlyArray<Suite>
}
type Selected = { readonly project: string; readonly name: string }

/** Every selected test, named by its file, the describe blocks around it and its title. */
const selectedIn = ({ title, specs = [], suites = [] }: Suite, outer = ''): ReadonlyArray<Selected> => [
  ...specs.flatMap((spec) => spec.tests.map(({ projectName }) => ({ project: projectName, name: `${outer}${title} ${spec.title}` }))),
  ...suites.flatMap((suite) => selectedIn(suite, `${outer}${title} `)),
]

describe('browser matrix', () => {
  it('leaves out of Firefox and WebKit exactly the listed tests, all of which exist', () => {
    const listing = execFileSync('pnpm', ['exec', 'playwright', 'test', '--config=playwright.matrix.config.ts', '--list', '--reporter=json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    const { suites } = JSON.parse(listing) as { readonly suites: ReadonlyArray<Suite> }
    const selected = suites.flatMap((suite) => selectedIn(suite))
    const inEngine = (engine: string): ReadonlyArray<string> => selected.flatMap(({ project, name }) =>
      project.startsWith(`${engine}-`) ? [`${project.slice(engine.length)} ${name}`] : [])
    const chromium = inEngine('chromium')
    const listed = CHROMIUM_ONLY.map(({ file, title }) => `${file} ${title}`).sort()
    for (const engine of ['firefox', 'webkit']) {
      const kept = new Set(inEngine(engine))
      expect(chromium.filter((name) => !kept.has(name)).map((name) => name.replace(/^\S+ /, '')).sort(), engine).toEqual(listed)
      expect(kept.size, engine).toBe(chromium.length - listed.length)
    }
  }, 60_000)
})
