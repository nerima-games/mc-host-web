import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const appDirectory = path.join(root, 'apps', 'web')
const STORAGE_NAMESPACE_FILE = 'storage-namespace.ts'

const sourceFiles = async (directory: string): Promise<ReadonlyArray<string>> => {
  const found: Array<string> = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await sourceFiles(absolute))
    else if (entry.name.endsWith('.ts')) found.push(absolute)
  }
  return found
}

const appSources = async (): Promise<ReadonlyArray<{ readonly file: string; readonly text: string }>> =>
  Promise.all((await sourceFiles(appDirectory)).map(async (file) => ({ file: path.relative(root, file), text: await readFile(file, 'utf8') })))

describe('GitHub Pages storage namespace', () => {
  it('writes the namespace only in the one module that defines it', async () => {
    const sources = await appSources()
    const offenders = sources.filter(({ file, text }) => !file.endsWith(STORAGE_NAMESPACE_FILE) && text.includes('tsumiki-lands'))
    expect(offenders.map(({ file }) => file)).toEqual([])
    expect(sources.some(({ file, text }) => file.endsWith(STORAGE_NAMESPACE_FILE) && text.includes("STORAGE_NAMESPACE = 'tsumiki-lands'"))).toBe(true)
  })

  it('has no storage name from before the namespace', async () => {
    const stale = (await appSources()).filter(({ text }) => /nerima-games-minecraft|mc-host-web\/quick|mc-compose:multiplayer/u.test(text))
    expect(stale.map(({ file }) => file)).toEqual([])
  })
})

describe('GitHub Pages base path', () => {
  it('navigates with relative URLs so the project path survives', async () => {
    const absolute = (await appSources()).filter(({ text }) =>
      /`\/\?|'\/\?|(?:assign|replace)\(\s*['"`]\/['"`?]/u.test(text) || /["'`]\/assets/u.test(text))
    expect(absolute.map(({ file }) => file)).toEqual([])
  })
})

describe('index.html', () => {
  it('carries the Content-Security-Policy meta that GitHub Pages cannot send as a header', async () => {
    const html = await readFile(path.join(root, 'index.html'), 'utf8')
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/u.exec(html)?.[1]
    expect(policy).toBeDefined()
    const directives = new Map((policy ?? '').split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/u)
      return [name, values] as const
    }))
    expect(directives.get('default-src')).toEqual(["'self'"])
    expect(directives.get('script-src')).toEqual(["'self'"])
    expect(directives.get('object-src')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'self'"])
    expect(directives.get('connect-src')).toContain('wss:')
    expect(directives.get('connect-src')).not.toContain('ws:')
  })

  it('has no inline script', async () => {
    const html = await readFile(path.join(root, 'index.html'), 'utf8')
    const inline = [...html.matchAll(/<script\b([^>]*)>/gu)].filter(([, attributes]) => !/\bsrc=/u.test(attributes ?? ''))
    expect(inline).toEqual([])
  })
})
