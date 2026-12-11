import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const MB = 1024 * 1024

/** Limits from docs/ux/85-github-pages.md §4.5. */
export const PAGES_SIZE_LIMITS: {
  readonly initialTransferGzipBytes: number
  readonly initialScriptGzipBytes: number
  readonly versionBytes: number
  readonly siteBytes: number
  readonly fileBytes: number
} = {
  initialTransferGzipBytes: 2 * MB,
  initialScriptGzipBytes: 1.2 * MB,
  versionBytes: 20 * MB,
  siteBytes: 300 * MB,
  fileBytes: 25 * MB,
}

export type PagesSizeScope = 'version' | 'site'

export type PagesSizeReport = {
  readonly files: number
  readonly totalBytes: number
  readonly largestFile: { readonly path: string; readonly bytes: number }
  readonly initialTransferGzipBytes: number
  readonly initialScriptGzipBytes: number
  readonly violations: ReadonlyArray<string>
}

const listFiles = async (root: string, directory: string = root): Promise<Array<string>> => {
  const found: Array<string> = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await listFiles(root, absolute))
    else if (entry.isFile()) found.push(path.relative(root, absolute).split(path.sep).join('/'))
  }
  return found
}

/**
 * The files the browser must fetch before the title screen can be used: the
 * entry HTML plus every script, stylesheet, and modulepreload it names. A
 * reference outside the output directory (an absolute URL) is not ours to size.
 */
export const initialFiles = (indexHtml: string, base: string): ReadonlyArray<string> => {
  const found = new Set<string>(['index.html'])
  const tags = indexHtml.matchAll(/<(?:script|link)\b[^>]*>/gu)
  for (const [tag] of tags) {
    const isStylesheet = /\brel="stylesheet"/u.test(tag)
    const isPreload = /\brel="modulepreload"/u.test(tag)
    const isScript = tag.startsWith('<script')
    if (!isScript && !isStylesheet && !isPreload) continue
    const reference = /\b(?:src|href)="([^"]+)"/u.exec(tag)?.[1]
    if (reference === undefined || !reference.startsWith(base)) continue
    found.add(reference.slice(base.length))
  }
  return [...found]
}

const gzipBytes = async (file: string): Promise<number> => gzipSync(await readFile(file)).length

/**
 * `version` measures one freshly built version; `site` measures the directory
 * after the previous versions' assets were merged in.
 */
export const measurePagesSize = async (
  directory: string,
  base: string,
  scope: PagesSizeScope,
): Promise<PagesSizeReport> => {
  const files = await listFiles(directory)
  if (files.length === 0) throw new Error(`No files under ${directory}`)
  const sizes = await Promise.all(files.map(async (file) => ({ path: file, bytes: (await stat(path.join(directory, file))).size })))
  const totalBytes = sizes.reduce((sum, file) => sum + file.bytes, 0)
  const largestFile = sizes.reduce((largest, file) => (file.bytes > largest.bytes ? file : largest))

  const indexHtml = await readFile(path.join(directory, 'index.html'), 'utf8')
  const initial = initialFiles(indexHtml, base)
  const missing = initial.filter((file) => !files.includes(file))
  if (missing.length > 0) throw new Error(`index.html references files that are not in the output: ${missing.join(', ')}`)
  const initialSizes = await Promise.all(initial.map(async (file) => ({ file, gzip: await gzipBytes(path.join(directory, file)) })))
  const initialTransferGzipBytes = initialSizes.reduce((sum, item) => sum + item.gzip, 0)
  const initialScriptGzipBytes = initialSizes
    .filter((item) => item.file.endsWith('.js'))
    .reduce((sum, item) => sum + item.gzip, 0)

  const violations: Array<string> = []
  const limit = PAGES_SIZE_LIMITS
  if (largestFile.bytes > limit.fileBytes) violations.push(`${largestFile.path} is ${String(largestFile.bytes)} bytes (limit ${String(limit.fileBytes)})`)
  if (scope === 'version') {
    if (initialTransferGzipBytes > limit.initialTransferGzipBytes) violations.push(`initial transfer is ${String(initialTransferGzipBytes)} gzip bytes (limit ${String(limit.initialTransferGzipBytes)})`)
    if (initialScriptGzipBytes > limit.initialScriptGzipBytes) violations.push(`initial scripts are ${String(initialScriptGzipBytes)} gzip bytes (limit ${String(limit.initialScriptGzipBytes)})`)
    if (totalBytes > limit.versionBytes) violations.push(`one version is ${String(totalBytes)} bytes (limit ${String(limit.versionBytes)})`)
  } else if (totalBytes > limit.siteBytes) {
    violations.push(`the site is ${String(totalBytes)} bytes (limit ${String(limit.siteBytes)})`)
  }

  return { files: files.length, totalBytes, largestFile, initialTransferGzipBytes, initialScriptGzipBytes, violations }
}
