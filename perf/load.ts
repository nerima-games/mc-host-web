import { loadavg } from 'node:os'

export type LoadSample = { readonly at: number; readonly one: number; readonly five: number }
export type LoadEvidence = { readonly start: number; readonly end: number; readonly samples: ReadonlyArray<LoadSample> }

const INTERVAL_MS = 1_000
const MAX_GAP_MS = 2_500
const MAX_ONE = 30
const MAX_FIVE = 32
const ZERO = 0
const ONE = 1
const MIN_SAMPLES = 2

const validSample = (sample: LoadSample, previous: number, end: number): boolean =>
  typeof sample === 'object' && sample !== null && Number.isFinite(sample.at) && Number.isFinite(sample.one) && Number.isFinite(sample.five)
    && sample.one >= ZERO && sample.one <= MAX_ONE && sample.five >= ZERO && sample.five < MAX_FIVE
    && sample.at >= previous && sample.at - previous <= MAX_GAP_MS && sample.at <= end

const validSamples = (samples: ReadonlyArray<LoadSample>, start: number, end: number): boolean => {
  if (samples.length < MIN_SAMPLES) { return false }
  let previous = start
  for (const sample of samples) {
    if (!validSample(sample, previous, end)) { return false }
    previous = sample.at
  }
  return samples[ZERO]!.at === start && previous === end
}

export const validLoad = (value: unknown): value is LoadEvidence => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) { return false }
  const evidence = value as Partial<LoadEvidence>
  if (!Number.isFinite(evidence.start) || !Number.isFinite(evidence.end) || evidence.start! > evidence.end! || !Array.isArray(evidence.samples)) { return false }
  return validSamples(evidence.samples, evidence.start!, evidence.end!)
}

export const loadExceeded = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null || !('samples' in value) || !Array.isArray(value.samples)) { return false }
  return value.samples.some((sample: unknown) => typeof sample === 'object' && sample !== null
    && (('one' in sample && typeof sample.one === 'number' && Number.isFinite(sample.one) && sample.one > MAX_ONE)
      || ('five' in sample && typeof sample.five === 'number' && Number.isFinite(sample.five) && sample.five >= MAX_FIVE)))
}

export const observeLoad = (): { readonly finish: () => LoadEvidence } => {
  const samples: LoadSample[] = []
  const sample = () => {
    const at = Date.now()
    const [one, five] = loadavg()
    samples.push({ at, five: five!, one: one! })
  }
  sample()
  const timer = setInterval(sample, INTERVAL_MS)
  return {
    finish: () => {
      clearInterval(timer)
      sample()
      return { end: samples.at(-ONE)!.at, samples, start: samples[ZERO]!.at }
    },
  }
}
