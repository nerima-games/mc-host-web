import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
const baseline = read(process.argv[2])
const candidate = read(process.argv[3])
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length % 2 === 0
    ? (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
    : sorted[Math.floor(sorted.length / 2)]
}

for (const browser of ['webkit-webgl', 'firefox-webgl', 'chromium-webgl']) {
  const rows = (data) => data.filter((row) => row.browser === browser)
  const before = rows(baseline)
  const after = rows(candidate)
  const first = after.filter((row) => row.name === 'first')
  const moved = after.filter((row) => row.name !== 'first')
  if (before.length !== 15 || after.length !== 15 || first.length !== 3 || moved.length !== 12) {
    throw new Error(`${browser}: expected 15 measurements per build, including 3 first and 12 moved`)
  }
  for (const name of ['first', '400,400', '800,0', '0,800', '-400,-400']) {
    if (before.filter((row) => row.name === name).length !== 3 || after.filter((row) => row.name === name).length !== 3) {
      throw new Error(`${browser}: expected 3 measurements for ${name} per build`)
    }
  }
  if ([...before, ...after].some((row) => row.outcome !== 'Success' || !row.saving.bracketed || row.saving.frames === 0 || row.saving.largest.length === 0)) {
    throw new Error(`${browser}: a save failed or produced no frame measurements`)
  }
  const beforeGap = Math.max(...before.map((row) => row.saving.largest[0]))
  const afterGap = Math.max(...after.map((row) => row.saving.largest[0]))
  const firstMedian = median(first.map((row) => row.saving.ms))
  const movedMedian = median(moved.map((row) => row.saving.ms))
  console.log(JSON.stringify({ browser, firstMedian, movedMedian, beforeGap, afterGap }))
  if (afterGap >= beforeGap * 1.2) throw new Error(`${browser}: maximum frame gap regressed by at least 20%`)
  if (browser === 'webkit-webgl' && (firstMedian > 3000 || movedMedian > 1500)) {
    throw new Error('WebKit save medians exceed the specified limits')
  }
}
