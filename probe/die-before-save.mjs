// Kills the player once in the two seconds before the first save, in the test before and after the change.
import { readFileSync, writeFileSync } from 'node:fs'

const wait = 'await page.waitForTimeout(2_000)\n'
const death = `${wait}    if (!(globalThis as { __killed?: boolean }).__killed) {
      ;(globalThis as { __killed?: boolean }).__killed = true
      for (let hit = 0; hit < 60 && !(await observe<Snapshot>(page, 'gameplay.snapshot')).dead; hit += 1) await callQa(page, 'gameplay.damage')
      console.log('KILLED ' + String((await observe<Snapshot>(page, 'gameplay.snapshot')).dead))
    }
`
for (const file of ['s16-random-play', 's16-before'].map((name) => `e2e/catalog/exec/${name}.catalog.ts`)) {
  const source = readFileSync(file, 'utf8')
  if (source.split(wait).length !== 2) throw new Error(`the wait was not found exactly once in ${file}`)
  writeFileSync(file, source.replace(wait, death))
}
