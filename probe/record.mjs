// usage: node record.mjs <workspace>   (cwd = workspace)
// Prints every raw frame alice receives between a portal command and the Pong that follows it.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const ws = process.argv[2]
const require = createRequire(`${ws}/package.json`)
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href)
const at = (path) => tsImport(`${ws}/${path}`, pathToFileURL(`${ws}/package.json`).href)
const { onStage, wire, WORLD } = await at('e2e/catalog/exec/s12-wire.ts')
const { SERVER_STATES } = await at('e2e/catalog/exec/s12-server-states.ts')

const cases = {
  EndPortalUseCommand: () => ({ portal: { x: 2, y: 200, z: 0 } }),
  NetherPortalUseCommand: (spawn) => ({ portal: { x: -1, y: Math.floor(spawn.y), z: 0 } }),
}
const short = (frame) => {
  const { worldSnapshot, authoritativeSnapshot, ...rest } = frame.message ?? frame
  const text = JSON.stringify(rest)
  return text.length > 330 ? `${text.slice(0, 330)}…(${text.length})` : text
}
for (const [tag, payload] of Object.entries(cases)) {
  for (const copies of [1, 2]) {
    await onStage(async ({ alice }) => {
      const revision = await alice.revision()
      const raw = []
      alice.socket.on('message', (data) => raw.push(JSON.parse(data.toString())))
      const frame = wire({ _tag: tag, commandId: 'c1', expectedRevision: revision, player: 'alice', world: WORLD, ...payload(alice.spawn) })
      for (let copy = 0; copy < copies; copy += 1) alice.send(frame)
      await alice.barrier()
      console.log(`\n== ${tag}, sent ${copies} time(s): ${frame}`)
      raw.forEach((entry, index) => console.log(`${index + 1}. ${short(entry)}`))
    }, SERVER_STATES[tag])
  }
}
process.exit(0)
