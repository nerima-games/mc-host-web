import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const EMPTY_COUNT = 0
const root = path.resolve(import.meta.dirname, '..')
const webOutput = path.join(root, 'dist', 'web')
const files = []

const collectFiles = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      await collectFiles(absolute)
    } else if (entry.isFile()) {
      files.push(path.relative(webOutput, absolute).split(path.sep).join('/'))
    }
  }
}

await collectFiles(webOutput)

if (files.length === EMPTY_COUNT) {
  throw new Error('Production web output is empty')
}

const entryHtml = 'index.html'
// GitHub Pages serves 404.html for unknown paths and skips Jekyll when
// .nojekyll exists; both must ship, and no other HTML page may.
const pagesStaticHtml = new Set(['404.html'])
const requiredPagesFiles = ['404.html', '.nojekyll']
const htmlFiles = files.filter((file) => file.endsWith('.html'))
if (!htmlFiles.includes(entryHtml)) {
  throw new Error('Production web output is missing index.html')
}

const missingPagesFiles = requiredPagesFiles.filter((file) => !files.includes(file))
if (missingPagesFiles.length > 0) {
  throw new Error(`Production web output is missing GitHub Pages files: ${missingPagesFiles.join(', ')}`)
}

const unexpectedHtml = htmlFiles.filter((file) => file !== entryHtml && !pagesStaticHtml.has(file))
const developmentArtifacts = files.filter((file) =>
  file.startsWith('apps/render-preview/')
  || file.startsWith('apps/shader-probe/')
  || /(?:^|\/)(?:renderPreview|shaderProbe)-/u.test(file)
)

if (unexpectedHtml.length > 0 || developmentArtifacts.length > 0) {
  const leakedEntries = [...new Set([...unexpectedHtml, ...developmentArtifacts])]
  throw new Error(`Development pages are present in production output: ${leakedEntries.join(', ')}`)
}

const scripts = files.filter((file) => file.endsWith('.js'))
if (scripts.length === EMPTY_COUNT) throw new Error('Production web output is missing JavaScript')
for (const file of scripts) {
  const source = await readFile(path.join(webOutput, file), 'utf8')
  if (['world.debug', 'screens.debug', '__SCREENS_LOADING_HOLD__', 'holdLoading', 'holdFlush', 'perf.debug', '__PERF_DEBUG__'].some((name) => source.includes(name))) {
    throw new Error(`Debug namespace or flag is present in production output: ${file}`)
  }
}

const entrySize = (await stat(path.join(webOutput, entryHtml))).size
if (entrySize === EMPTY_COUNT) {
  throw new Error('Production web entry is empty')
}

process.stdout.write(`verified ${files.length} production web files; development pages are absent\n`)
