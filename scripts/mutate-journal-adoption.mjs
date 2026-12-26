import { readFileSync, writeFileSync } from 'node:fs'

const path = 'apps/web/platform-adapters.ts'
const source = readFileSync(path, 'utf8')
const before = 'const adoption = await runStorage(Effect.provide(adoptUnloadJournal(() => window.localStorage, sessionId, deps.worldLockHeld).pipe(Effect.result), storageContext))'
if (source.split(before).length !== 2) throw new Error('Expected exactly one journal adoption call')
writeFileSync(path, source.replace(before, 'const adoption = Result.succeed(undefined)'))
