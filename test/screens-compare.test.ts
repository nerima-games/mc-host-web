import { describe, expect, it } from '@effect/vitest'
import { PNG } from 'pngjs'

import { approvalCaption, approvedBaseline, baselineHash, compareImages, ImageDimensionsMismatch } from '../e2e/screens/compare'

describe('screen comparison and approval', () => {
  it('enforces the difference and approval boundaries', () => {
    const image = (changed: number): Buffer => {
      const png = new PNG({ width: 1000, height: 1 })
      for (let pixel = 0; pixel < 1000; pixel += 1) {
        const color = pixel < changed ? 255 : 0
        png.data.set([color, color, color, 255], pixel * 4)
      }
      return PNG.sync.write(png)
    }
    const baseline = image(0)
    expect(compareImages(image(0), baseline).fraction).toBe(0)
    expect(compareImages(image(1), baseline)).toMatchObject({ differentPixels: 1, fraction: 0.001, matches: true })
    expect(compareImages(image(2), baseline)).toMatchObject({ differentPixels: 2, fraction: 0.002, matches: false })
    const id = 'screen/S08/default/ja/1280'
    const approval = { id, baselineSha256: baselineHash(baseline), verdict: 'approved', reviewer: 'reviewer', review: 'https://github.com/nerima-games/mc-host-web/pull/1#pullrequestreview-1', findings: 'Reviewed', compared: [{ kind: 'spec', ref: 'docs/ux/20-screens-play.md#S08' }] }
    expect(approvedBaseline([approval], id, baseline)).toEqual(approval)
    expect(approvalCaption({ ...approval, verdict: 'approved', review: 'https://github.com/nerima-games/mc-host-web/pull/153#pullrequestreview-1' })).toBe('承認: reviewer · PR #153')
    expect(approvedBaseline([approval], id, image(1))).toBeUndefined()
    expect(approvedBaseline([], id, baseline)).toBeUndefined()
    expect(() => approvedBaseline([approval, approval], id, baseline)).toThrow()
    expect(() => approvedBaseline([{ ...approval, review: 'invalid' }], id, baseline)).toThrow()
    expect(() => compareImages(PNG.sync.write(new PNG({ width: 2, height: 1 })), baseline)).toThrow(ImageDimensionsMismatch)
  })
})
