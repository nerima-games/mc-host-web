import path from 'node:path'
import { measurePagesSize, type PagesSizeScope } from './pages-size'

const [directoryArgument, scopeArgument, baseArgument] = process.argv.slice(2)
if (directoryArgument === undefined || (scopeArgument !== 'version' && scopeArgument !== 'site') || baseArgument === undefined) {
  throw new Error('usage: verify-pages-size <directory> <version|site> <base path>')
}
const scope: PagesSizeScope = scopeArgument

const report = await measurePagesSize(path.resolve(directoryArgument), baseArgument, scope)
process.stdout.write(`${JSON.stringify({ scope, ...report })}\n`)
if (report.violations.length > 0) {
  throw new Error(`Pages size limits exceeded: ${report.violations.join('; ')}`)
}
