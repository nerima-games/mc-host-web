import { loadavg } from 'node:os'

export type LoadSample = { readonly at: number; readonly one: number; readonly five: number }
export type LoadEvidence = { readonly start: number; readonly end: number; readonly samples: ReadonlyArray<LoadSample> }

const INTERVAL_MS = 1_000
const MAX_GAP_MS = 2_500
const MAX_ONE = 30
const MAX_FIVE = 32

export const validLoad = (value: unknown): value is LoadEvidence => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const evidence = value as Partial<LoadEvidence>
  if (!Number.isFinite(evidence.start) || !Number.isFinite(evidence.end) || evidence.start! > evidence.end! || !Array.isArray(evidence.samples) || evidence.samples.length < 2) return false
  let previous = evidence.start!
  for (const sample of evidence.samples) {
    if (typeof sample !== 'object' || sample === null || !Number.isFinite(sample.at) || !Number.isFinite(sample.one) || !Number.isFinite(sample.five)
      || sample.one < 0 || sample.one > MAX_ONE || sample.five < 0 || sample.five >= MAX_FIVE
      || sample.at < previous || sample.at - previous > MAX_GAP_MS || sample.at > evidence.end!) return false
    previous = sample.at
  }
  return evidence.samples[0]!.at === evidence.start && previous === evidence.end
}

export const observeLoad = (): { readonly finish: () => LoadEvidence } => {
  const samples: LoadSample[] = []
  const sample = () => {
    const at = Date.now()
    const [one, five] = loadavg()
    samples.push({ at, one: one!, five: five! })
  }
  sample()
  const timer = setInterval(sample, INTERVAL_MS)
  return {
    finish: () => {
      clearInterval(timer)
      sample()
      return { start: samples[0]!.at, end: samples.at(-1)!.at, samples }
    },
  }
}
