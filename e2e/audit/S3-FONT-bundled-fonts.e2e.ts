import { expect, test } from '@playwright/test'

type Face = { readonly family: string; readonly weight: string; readonly text: string }

/** One probe per bundled face; the Noto Sans JP text touches all four unicode-range parts. */
const FACES: ReadonlyArray<Face> = [
  { family: 'DotGothic16', weight: '400', text: 'ツミキの大地 0123' },
  { family: 'Noto Sans JP', weight: '400', text: 'あア一晴語Abc' },
  { family: 'Noto Sans JP', weight: '700', text: 'あア一晴語Abc' },
  { family: 'JetBrains Mono', weight: '400', text: 'x: -12.5 y: 64' },
  { family: 'JetBrains Mono', weight: '600', text: 'x: -12.5 y: 64' },
]

test('the three bundled screen fonts load from the site', { tag: '@audit:S3-FONT/bundled-fonts' }, async ({ page, baseURL }) => {
  const external: Array<string> = []
  const origin = new URL(baseURL!).origin
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && new URL(request.url()).origin !== origin) external.push(request.url())
  })
  await page.goto('/')
  for (const face of FACES) {
    const result = await page.evaluate(async ({ family, weight, text }) => {
      const descriptor = `${weight} 16px "${family}"`
      await document.fonts.load(descriptor, text)
      // `check` is also true when no @font-face matches, so count the loaded faces to rule that out.
      const loaded = [...document.fonts].filter((font) => font.family.replaceAll('"', '') === family && font.weight === weight && font.status === 'loaded').length
      return { check: document.fonts.check(descriptor, text), loaded }
    }, face)
    expect(result.loaded, `${face.family} ${face.weight} has a loaded face`).toBeGreaterThan(0)
    expect(result.check, `${face.family} ${face.weight} document.fonts.check`).toBe(true)
  }
  expect(external).toEqual([])
})
