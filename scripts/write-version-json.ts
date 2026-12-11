import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SESSION_FORMAT_VERSION } from '../apps/web/session-persistence'

const [directoryArgument] = process.argv.slice(2)
const commit = process.env['COMMIT_SHA']
if (directoryArgument === undefined || commit === undefined || commit.length === 0) {
  throw new Error('usage: COMMIT_SHA=<sha> write-version-json <directory>')
}

const manifest: unknown = JSON.parse(await readFile(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8'))
const version = typeof manifest === 'object' && manifest !== null && 'version' in manifest ? manifest.version : undefined
if (typeof version !== 'string') throw new Error('package.json has no version')

const versionJson = { version, commit, builtAt: new Date().toISOString(), storageSchema: SESSION_FORMAT_VERSION }
await writeFile(path.resolve(directoryArgument, 'version.json'), `${JSON.stringify(versionJson, null, 2)}\n`)
