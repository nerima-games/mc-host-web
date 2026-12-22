import { createHash } from 'node:crypto'
import path from 'node:path'

import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'

export const MAX_DIFFERENCE = 0.001

export type Comparison = {
  readonly differentPixels: number
  readonly fraction: number
  readonly diff: Buffer
  readonly matches: boolean
}

export class ImageDimensionsMismatch extends Error {}

export const compareImages = (actualBytes: Buffer, baselineBytes: Buffer): Comparison => {
  const actual = PNG.sync.read(actualBytes)
  const baseline = PNG.sync.read(baselineBytes)
  if (actual.width !== baseline.width || actual.height !== baseline.height) {
    throw new ImageDimensionsMismatch('Screenshot dimensions differ from the baseline')
  }
  const diff = new PNG({ width: actual.width, height: actual.height })
  const differentPixels = pixelmatch(actual.data, baseline.data, diff.data, actual.width, actual.height, { threshold: 0.2 })
  const fraction = differentPixels / (actual.width * actual.height)
  return { differentPixels, fraction, diff: PNG.sync.write(diff), matches: fraction <= MAX_DIFFERENCE }
}

export const baselineHash = (baseline: Buffer): string => createHash('sha256').update(baseline).digest('hex')

export type Approval = {
  readonly id: string
  readonly baselineSha256: string
  readonly verdict: 'approved'
  readonly reviewer: string
  readonly review: string
  readonly findings: string
  readonly compared: readonly { readonly kind: string; readonly ref: string }[]
}

export const approvedBaseline = (input: unknown, id: string, baseline: Buffer): Approval | undefined => {
  if (!Array.isArray(input)) throw new Error('Approvals must be an array')
  const matching = input.filter((entry: unknown) => typeof entry === 'object' && entry !== null && Reflect.get(entry, 'id') === id)
  if (matching.length > 1) throw new Error(`Duplicate approval: ${id}`)
  const entry: unknown = matching[0]
  if (typeof entry !== 'object' || entry === null) return undefined
  const record = entry as Record<string, unknown>
  if (record['verdict'] !== 'approved' || record['baselineSha256'] !== baselineHash(baseline)) return undefined
  if (typeof record['reviewer'] !== 'string' || record['reviewer'].trim() === '' ||
      typeof record['review'] !== 'string' || !/^https:\/\/github\.com\/nerima-games\/mc-host-web\/pull\/\d+#pullrequestreview-\d+$/.test(record['review']) ||
      typeof record['findings'] !== 'string' || record['findings'].trim() === '' ||
      !Array.isArray(record['compared']) || record['compared'].length === 0 ||
      !record['compared'].every((item: unknown) => typeof item === 'object' && item !== null &&
        ['boardPng', 'boardSource', 'spec', 'jaBaseline', 'layoutRule'].includes(Reflect.get(item, 'kind')) &&
        typeof Reflect.get(item, 'ref') === 'string' && Reflect.get(item, 'ref').length > 0)) {
    throw new Error(`Invalid approval: ${id}`)
  }
  return entry as Approval
}

export const approvalCaption = (approval: Approval): string =>
  `承認: ${approval.reviewer} · PR #${path.posix.basename(new URL(approval.review).pathname)}`
