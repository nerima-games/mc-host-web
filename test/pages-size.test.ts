import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initialFiles, measurePagesSize, PAGES_SIZE_LIMITS } from '../scripts/pages-size'

const BASE = '/mc-host-web/'
const INDEX_HTML = `<!doctype html><html><head>
<script type="module" crossorigin src="${BASE}assets/main-1.js"></script>
<link rel="modulepreload" crossorigin href="${BASE}assets/three-1.js">
<link rel="stylesheet" href="${BASE}assets/main-1.css">
<link rel="icon" href="data:,">
<link rel="preconnect" href="https://example.test/">
</head><body></body></html>`

const directories: Array<string> = []
const makeSite = async (files: Readonly<Record<string, string | Buffer>>): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pages-size-'))
  directories.push(directory)
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true })
    await writeFile(path.join(directory, name), content)
  }
  return directory
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('initialFiles', () => {
  it('lists the entry HTML and the scripts, stylesheets, and preloads under the base path', () => {
    expect(initialFiles(INDEX_HTML, BASE)).toEqual([
      'index.html',
      'assets/main-1.js',
      'assets/three-1.js',
      'assets/main-1.css',
    ])
  })
})

describe('measurePagesSize', () => {
  const smallSite = { 'index.html': INDEX_HTML, 'assets/main-1.js': 'a', 'assets/three-1.js': 'b', 'assets/main-1.css': 'c' }

  it('passes a small version', async () => {
    const report = await measurePagesSize(await makeSite(smallSite), BASE, 'version')
    expect(report.violations).toEqual([])
    expect(report.files).toBe(4)
  })

  it('counts only gzip bytes of the files the entry HTML loads', async () => {
    const report = await measurePagesSize(await makeSite({ ...smallSite, 'assets/late-1.ogg': Buffer.alloc(1_000_000, 7) }), BASE, 'version')
    expect(report.initialTransferGzipBytes).toBeLessThan(1_000)
    expect(report.totalBytes).toBeGreaterThan(1_000_000)
  })

  it('rejects a single file above the file limit in either scope', async () => {
    const site = await makeSite({ ...smallSite, 'assets/huge.bin': Buffer.alloc(PAGES_SIZE_LIMITS.fileBytes + 1) })
    const version = await measurePagesSize(site, BASE, 'version')
    expect(version.violations).toEqual([expect.stringContaining('assets/huge.bin'), expect.stringContaining('one version')])
    const merged = await measurePagesSize(site, BASE, 'site')
    expect(merged.violations).toEqual([expect.stringContaining('assets/huge.bin')])
  })

  it('rejects initial scripts above the script limit', async () => {
    // Incompressible bytes keep the gzip size close to the raw size.
    const noise = Buffer.alloc(1.3 * 1024 * 1024)
    for (let index = 0; index < noise.length; index += 1) noise[index] = Math.floor(Math.sin(index * 12.9898) * 43758.5453 * 255) & 0xff
    const report = await measurePagesSize(await makeSite({ ...smallSite, 'assets/main-1.js': noise }), BASE, 'version')
    expect(report.violations).toEqual([expect.stringContaining('initial scripts')])
  })

  it('fails when the entry HTML names a file that is not in the output', async () => {
    const site = await makeSite({ 'index.html': INDEX_HTML, 'assets/main-1.js': 'a' })
    await expect(measurePagesSize(site, BASE, 'version')).rejects.toThrow('assets/three-1.js')
  })

  it('fails on an empty directory', async () => {
    await expect(measurePagesSize(await makeSite({}), BASE, 'site')).rejects.toThrow('No files')
  })
})
