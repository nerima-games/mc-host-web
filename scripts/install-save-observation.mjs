import { readFileSync, writeFileSync } from 'node:fs'

const trace = (kind) => `;(Reflect.get(globalThis, '__saveProbeTrace') as undefined | ((kind: string) => void))?.('${kind}')`
const changes = [
  {
    path: 'apps/web/browser-preview.ts',
    replacements: [
      ['            frameRunning = true\n            const fiber =', `            frameRunning = true\n            ${trace('frame-start')}\n            const fiber =`],
      ['            frameRunning = false\n            activeFrame = undefined', `            ${trace('frame-end')}\n            frameRunning = false\n            activeFrame = undefined`],
    ],
  },
  {
    path: 'apps/web/session-save-coordinator.ts',
    replacements: [
      ['    saveRunning = true\n    try {', `    saveRunning = true\n    ${trace('save-start')}\n    try {`],
      ['      saveRunning = false\n      if (savePending)', `      ${trace('save-end')}\n      saveRunning = false\n      if (savePending)`],
    ],
  },
]
const updated = changes.map(({ path, replacements }) => {
  let source = readFileSync(path, 'utf8')
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw new Error(`Expected one observation anchor in ${path}`)
    source = source.replace(before, after)
  }
  return { path, source }
})
if (process.argv.slice(2).length > 1 || (process.argv[2] !== undefined && process.argv[2] !== '--check')) {
  throw new Error('Expected no arguments or --check')
}
if (process.argv[2] !== '--check') {
  for (const { path, source } of updated) writeFileSync(path, source)
}
console.log(`Validated ${String(updated.length)} observation sources`)
