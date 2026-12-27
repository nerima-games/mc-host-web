import { expect, test } from '@playwright/test'

type Probe = {
  readonly family: string
  readonly weight: string
  readonly text: string
  /** Every face the page must declare for this family and weight, as `unicodeRange:status`. Browsers differ in the case of the range. */
  readonly faces: ReadonlyArray<string>
}

const ALL = 'U+0-10FFFF:loaded'
/** Noto Sans JP is split in four parts that together cover the BMP once; the text touches all four. */
const NOTO_PARTS: ReadonlyArray<string> = [
  'U+0-4DFF, U+A000-FFFF:loaded',
  'U+4E00-5FFF:loaded',
  'U+6000-77FF:loaded',
  'U+7800-9FFF:loaded',
]

const PROBES: ReadonlyArray<Probe> = [
  { family: 'DotGothic16', weight: '400', text: 'ツミキの大地 0123', faces: [ALL] },
  { family: 'Noto Sans JP', weight: '400', text: 'あア一晴語Abc', faces: NOTO_PARTS },
  { family: 'Noto Sans JP', weight: '700', text: 'あア一晴語Abc', faces: NOTO_PARTS },
  { family: 'JetBrains Mono', weight: '400', text: 'x: -12.5 y: 64', faces: [ALL] },
  { family: 'JetBrains Mono', weight: '600', text: 'x: -12.5 y: 64', faces: [ALL] },
]

test('the three bundled screen fonts load from the site', { tag: '@audit:S3-FONT/bundled-fonts' }, async ({ page, baseURL }, testInfo) => {
  const external: Array<string> = []
  const origin = new URL(baseURL!).origin
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && new URL(request.url()).origin !== origin) external.push(request.url())
  })
  await page.goto('/')
  for (const probe of PROBES) {
    const result = await page.evaluate(async ({ family, weight, text }) => {
      const descriptor = `${weight} 16px "${family}"`
      await document.fonts.load(descriptor, text)
      // `check` is also true when no @font-face matches, so the declared faces are compared too.
      const faces = [...document.fonts]
        .filter((font) => font.family.replaceAll('"', '') === family && font.weight === weight)
        .map((font) => `${font.unicodeRange.toUpperCase()}:${font.status}`)
        .sort()
      return { check: document.fonts.check(descriptor, text), faces }
    }, probe)
    expect(result.faces, `${probe.family} ${probe.weight} faces`).toEqual([...probe.faces].sort())
    expect(result.check, `${probe.family} ${probe.weight} document.fonts.check`).toBe(true)
  }
  expect(external).toEqual([])
  expect(await page.evaluate(() => window.__NERIMA_GAMES_QA__)).toBeUndefined()
  testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
})
