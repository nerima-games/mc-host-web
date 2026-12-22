import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { devices, expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { captureStableScreen, readVisibleText } from '../helpers/screens'
import { SCREEN_CATALOG, SCREEN_CATALOG_COMPLETE } from './catalog'
import { approvedBaseline, baselineHash, compareImages, ImageDimensionsMismatch } from './compare'

type Check = {
  id: string
  title: string
  group: 'screen' | 'ux' | 'audit'
  owner: string
  verdict: 'pass' | 'fail' | 'missing'
  reason?: string
  value?: number
  threshold?: string
  evidence: { kind: 'image' | 'imageDiff' | 'json'; path: string; caption?: string }[]
  testRef: { file: string }
  measuredAt: string
}

const readOptional = async (file: string): Promise<Buffer | undefined> => {
  try { return await readFile(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const setLanguage = async (page: Page, language: 'ja' | 'en'): Promise<void> => {
  await page.locator('[data-language]').evaluate((element, value) => {
    const select = element as HTMLSelectElement
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }, language)
  await expect(page.locator('html')).toHaveAttribute('lang', language)
}

test('comparison and approval enforce the boundary', () => {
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
  expect(approvedBaseline([approval], id, image(1))).toBeUndefined()
  expect(approvedBaseline([], id, baseline)).toBeUndefined()
  expect(() => approvedBaseline([approval, approval], id, baseline)).toThrow()
  expect(() => approvedBaseline([{ ...approval, review: 'invalid' }], id, baseline)).toThrow()
  expect(() => compareImages(PNG.sync.write(new PNG({ width: 2, height: 1 })), baseline)).toThrow(ImageDimensionsMismatch)
})

test('capture screen states and produce checks', async ({ browser }, testInfo) => {
  const output = testInfo.outputPath('screens')
  await mkdir(output, { recursive: true })
  const checks: Check[] = []
  const measuredAt = new Date().toISOString()
  let internalIds = 0
  let textMissing = false
  let localizationFailures = 0
  let fontFailures = 0
  let qaCommands = 0
  const writeEvidence = async (name: string, bytes: Buffer): Promise<string> => {
    await writeFile(path.join(output, name), bytes)
    return `screens/${name}`
  }
  for (const entry of SCREEN_CATALOG) {
    const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL: E2E_DEBUG_BASE_URL, deviceScaleFactor: 1, hasTouch: entry.touch === true })
    const page = await context.newPage()
    await entry.arrange(page)
    const japaneseStructures = new Map<number, string>()
    const fontsLoaded = await page.evaluate(async () => {
      const results = await Promise.all(['16px DotGothic16', '16px "Noto Sans JP"', '16px "JetBrains Mono"'].map((font) => document.fonts.load(font)))
      return results.every((faces) => faces.length > 0 && faces.every((face) => face.status === 'loaded'))
    })
    if (!fontsLoaded) fontFailures += 1
    for (const language of ['ja', 'en'] as const) {
      await setLanguage(page, language)
      for (const viewport of [{ width: 1280, height: 720 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport)
        const id = `screen/${entry.screen}/${entry.state}/${language}/${viewport.width}`
        const name = `${entry.screen}-${entry.state}-${language}-${viewport.width}`
        const screenshot = await captureStableScreen(page, entry.screen, entry.state, entry.world)
        const evidence: Check['evidence'] = [{ kind: 'image', path: await writeEvidence(`${name}-actual.png`, screenshot), caption: '今' }]
        const baselinePath = path.join('e2e/screens/__baseline__', entry.screen, entry.state, `${language}-${viewport.width}.png`)
        if (process.env['SCREENS_UPDATE'] === '1') {
          await mkdir(path.dirname(baselinePath), { recursive: true })
          await writeFile(baselinePath, screenshot)
        }
        const baseline = await readOptional(baselinePath)
        const approvalsBytes = await readOptional(path.join('e2e/screens/approvals', `${entry.screen}.json`))
        const approval = baseline === undefined || approvalsBytes === undefined ? undefined : approvedBaseline(JSON.parse(approvalsBytes.toString('utf8')) as unknown, id, baseline)
        let verdict: Check['verdict'] = 'missing'
        let reason: string | undefined = '基準画像が未承認'
        let value: number | undefined
        if (baseline !== undefined) {
          evidence.push({ kind: 'image', path: await writeEvidence(`${name}-baseline.png`, baseline), caption: '基準' })
          try {
            const comparison = compareImages(screenshot, baseline)
            evidence.push({ kind: 'imageDiff', path: await writeEvidence(`${name}-diff.png`, comparison.diff), caption: '差分' })
            value = comparison.fraction
            if (approval !== undefined) {
              verdict = comparison.matches ? 'pass' : 'fail'
              reason = comparison.matches ? undefined : '画像の差が 0.1% を超えました'
            }
          } catch (error) {
            if (!(error instanceof ImageDimensionsMismatch)) throw error
            if (approval !== undefined) { verdict = 'fail'; reason = '画像の寸法が一致しません' }
          }
          if (approval !== undefined) {
            evidence.push({ kind: 'json', path: await writeEvidence(`${name}-approval.json`, Buffer.from(JSON.stringify(approval, null, 2))), caption: `承認: ${approval.reviewer}` })
          }
        }
        checks.push({ id, title: entry.title, group: 'screen', owner: 'mc-host-web', verdict, ...(reason === undefined ? {} : { reason }), ...(value === undefined ? {} : { value }), threshold: '≤ 0.1%', evidence, testRef: { file: 'e2e/screens/capture.screens.ts' }, measuredAt })
        const text = await readVisibleText(page)
        if (text.kind === 'missing') textMissing = true
        else internalIds += text.text.reduce((count, line) => count + [...line.matchAll(/(^|\s)[a-z0-9_]+:[a-z0-9_]+|\b[a-z]+_[a-z_]+\b/g)].length, 0)
        const structure = await page.locator(`[data-screen="${entry.screen}"][data-screen-state="${entry.state}"]`).first().evaluate((root) => JSON.stringify(Array.from(root.querySelectorAll('*'), (node) => [node.tagName, node.getAttribute('role'), node.getAttribute('data-mx-ui')])))
        if (language === 'ja') japaneseStructures.set(viewport.width, structure)
        else if (structure !== japaneseStructures.get(viewport.width)) localizationFailures += 1
      }
    }
    const stateChanges: unknown = await page.evaluate(() => Reflect.get(window.__NERIMA_GAMES_QA__ ?? {}, 'stateChangingQaCommands'))
    if (typeof stateChanges !== 'number' || !Number.isSafeInteger(stateChanges) || stateChanges < 0) throw new Error('QA command count is unavailable')
    qaCommands += stateChanges
    if (!Number.isSafeInteger(qaCommands)) throw new Error('QA command count overflow')
    await context.close()
  }
  const common: Pick<Check, 'owner' | 'evidence' | 'testRef' | 'measuredAt'> = { owner: 'mc-host-web', evidence: [], testRef: { file: 'e2e/screens/capture.screens.ts' }, measuredAt }
  const textVerdict = internalIds > 0 ? 'fail' : textMissing || !SCREEN_CATALOG_COMPLETE ? 'missing' : 'pass'
  const textReason = internalIds > 0 ? '内部 ID が表示されています' : textMissing ? 'ui.visibleText を観測できません' : '全画面の走査が未完了です'
  checks.push({ ...common, id: 'ux/8', title: '内部 ID を出さない', group: 'ux', verdict: textVerdict, value: internalIds, threshold: '0', ...(textVerdict === 'pass' ? {} : { reason: textReason }) })
  checks.push({ ...common, id: 'audit/UI1/display-names', title: '表示名', group: 'audit', verdict: textVerdict, value: internalIds, threshold: '0', ...(textVerdict === 'pass' ? {} : { reason: textReason }) })
  const localizationVerdict = localizationFailures > 0 || fontFailures > 0 ? 'fail' : SCREEN_CATALOG_COMPLETE ? 'pass' : 'missing'
  checks.push({ ...common, id: 'audit/UI4/localization', title: 'ローカライズ', group: 'audit', verdict: localizationVerdict, ...(localizationVerdict === 'pass' ? {} : { reason: localizationFailures > 0 ? '言語間の構造が一致しません' : fontFailures > 0 ? '書体を読み込めません' : '全画面の確認が未完了です' }) })
  await writeFile(path.join(output, 'checks.json'), JSON.stringify(checks, null, 2))
  await writeFile(path.join(output, 'checks.json.qa'), String(qaCommands))
  await testInfo.attach('screen-checks', { path: path.join(output, 'checks.json'), contentType: 'application/json' })
  expect(checks.filter((check) => check.verdict === 'fail')).toEqual([])
})
