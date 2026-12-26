// Breaks the game on purpose: 0.3 simulated seconds after a loss of health, all of it comes back for free.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'apps/web/main.ts'
const before = '(value) => { simulationElapsedSecs = value }'
const after = `(value) => {
          simulationElapsedSecs = value
          const hurt = Effect.runSync(world.vitals.snapshot)
          if (hurt.healthPoints <= 0 || hurt.healthPoints >= hurt.maxHealthPoints) hurtSince = undefined
          else {
            hurtSince ??= value
            if (value - hurtSince >= 0.3) Effect.runSync(world.vitals.heal((hurt.maxHealthPoints - hurt.healthPoints) as never))
          }
        }`
const source = readFileSync(file, 'utf8')
if (source.split(before).length !== 2) throw new Error('the clock setter was not found exactly once')
const declared = 'let simulationElapsedSecs = 0\n'
if (source.split(declared).length !== 2) throw new Error('the clock was not found exactly once')
writeFileSync(file, source.replace(before, after).replace(declared, `${declared}  let hurtSince: number | undefined\n`))
