import { expect, it } from 'vitest'
import { validLoad } from '../perf/load'

it('requires complete load observations across the entire window', () => {
  const good = { start: 1_000, end: 3_000, samples: [
    { at: 1_000, one: 30, five: 31.99 },
    { at: 2_000, one: 29, five: 31 },
    { at: 3_000, one: 28, five: 30 },
  ] }
  expect(validLoad(good)).toBe(true)
  expect(validLoad(undefined)).toBe(false)
  expect(validLoad({ ...good, samples: [] })).toBe(false)
  expect(validLoad({ ...good, samples: good.samples.slice(1) })).toBe(false)
  expect(validLoad({ ...good, end: 3_001 })).toBe(false)
  expect(validLoad({ ...good, samples: [good.samples[0], { ...good.samples[1]!, one: 30.01 }, good.samples[2]] })).toBe(false)
  expect(validLoad({ ...good, samples: [good.samples[0], { ...good.samples[1]!, five: 32 }, good.samples[2]] })).toBe(false)
  expect(validLoad({ ...good, end: 4_000, samples: [good.samples[0], { ...good.samples[2]!, at: 4_000 }] })).toBe(false)
})
