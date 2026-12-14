import { readFileSync } from 'node:fs'
import path from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..')

type Face = { readonly family: string; readonly file: string; readonly ranges: ReadonlyArray<readonly [number, number]> }

const FACE_PATTERN = /@font-face\s*\{([^}]*)\}/gu

const parseRanges = (value: string | undefined): ReadonlyArray<readonly [number, number]> => {
  if (value === undefined) return [[0, 0x10ffff]]
  return value.split(',').map((part) => {
    const [from = '', to = from] = part.trim().replace(/^U\+/u, '').split('-')
    return [Number.parseInt(from, 16), Number.parseInt(to.replace(/^U\+/u, ''), 16)] as const
  })
}

const readFaces = (): ReadonlyArray<Face> => {
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  return [...html.matchAll(FACE_PATTERN)].map(([, body = '']) => {
    const family = /font-family:\s*'([^']+)'/u.exec(body)?.[1]
    const file = /url\('\/fonts\/([^']+)'\)/u.exec(body)?.[1]
    if (family === undefined || file === undefined) throw new Error(`Unreadable @font-face: ${body}`)
    return { family, file, ranges: parseRanges(/unicode-range:\s*([^;]+);/u.exec(body)?.[1]) }
  })
}

/** Offsets of the sfnt tables inside a WOFF2 file after Brotli; only `cmap` is read, and it is never transformed. */
const WOFF2_TAGS_BEFORE_GLYF = 10
const cmapOf = (file: string): ReadonlySet<number> => {
  const bytes = readFileSync(path.join(ROOT, 'public/fonts', file))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(0)).toBe(0x774f4632)
  const numTables = view.getUint16(12)
  const compressedLength = view.getUint32(20)
  let at = 48
  const readBase128 = (): number => {
    let value = 0
    for (let i = 0; i < 5; i += 1) {
      const byte = view.getUint8(at)
      at += 1
      value = value * 128 + (byte & 0x7f)
      if ((byte & 0x80) === 0) return value
    }
    throw new Error('Bad UIntBase128')
  }
  const tables: Array<{ readonly tag: number | string; readonly length: number }> = []
  for (let i = 0; i < numTables; i += 1) {
    const flags = view.getUint8(at)
    at += 1
    const tagIndex = flags & 0x3f
    const version = flags >> 6
    let tag: number | string = tagIndex
    if (tagIndex === 63) {
      tag = String.fromCodePoint(...bytes.subarray(at, at + 4))
      at += 4
    }
    const original = readBase128()
    const glyfOrLoca = tag === WOFF2_TAGS_BEFORE_GLYF || tag === WOFF2_TAGS_BEFORE_GLYF + 1
    const transformed = glyfOrLoca ? version === 0 : tag === 3 && version === 1
    tables.push({ tag, length: transformed ? readBase128() : original })
  }
  const data = brotliDecompressSync(bytes.subarray(at, at + compressedLength))
  let cmapAt = 0
  for (const table of tables) {
    if (table.tag === 0) break
    cmapAt += table.length
  }
  expect(tables.some((table) => table.tag === 0)).toBe(true)
  const sfnt = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const found = new Set<number>()
  const subtables = sfnt.getUint16(cmapAt + 2)
  for (let i = 0; i < subtables; i += 1) {
    const start = cmapAt + sfnt.getUint32(cmapAt + 4 + i * 8 + 4)
    const format = sfnt.getUint16(start)
    if (format === 4) {
      const segments = sfnt.getUint16(start + 6) / 2
      const ends = start + 14
      const starts = ends + segments * 2 + 2
      const deltas = starts + segments * 2
      const offsets = deltas + segments * 2
      for (let s = 0; s < segments; s += 1) {
        const low = sfnt.getUint16(starts + s * 2)
        const high = sfnt.getUint16(ends + s * 2)
        const rangeOffset = sfnt.getUint16(offsets + s * 2)
        for (let code = low; code <= high && code < 0xffff; code += 1) {
          const glyph = rangeOffset === 0
            ? (code + sfnt.getInt16(deltas + s * 2)) & 0xffff
            : sfnt.getUint16(offsets + s * 2 + rangeOffset + (code - low) * 2)
          if (glyph !== 0) found.add(code)
        }
      }
    } else if (format === 12) {
      const groups = sfnt.getUint32(start + 12)
      for (let g = 0; g < groups; g += 1) {
        const low = sfnt.getUint32(start + 16 + g * 12)
        const high = sfnt.getUint32(start + 20 + g * 12)
        for (let code = low; code <= high; code += 1) found.add(code)
      }
    }
  }
  return found
}

type Required = {
  readonly sources: ReadonlyArray<string>
  readonly families: Readonly<Record<string, { readonly required: string; readonly tolerated: ReadonlyArray<{ readonly char: string; readonly reason: string }> }>>
}

const REQUIRED = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/bundled-font-required-chars.json'), 'utf8')) as Required

describe('bundled font coverage (docs/ux Q7)', () => {
  const faces = readFaces()
  const cmaps = new Map<string, ReadonlySet<number>>()
  const cmap = (file: string): ReadonlySet<number> => {
    const cached = cmaps.get(file)
    if (cached !== undefined) return cached
    const read = cmapOf(file)
    cmaps.set(file, read)
    return read
  }

  it('names its sources and gives every tolerated gap a reason', () => {
    expect(REQUIRED.sources.length).toBeGreaterThan(0)
    for (const family of Object.values(REQUIRED.families)) {
      for (const gap of family.tolerated) {
        expect(gap.reason.length, gap.char).toBeGreaterThan(10)
        expect(family.required.includes(gap.char), `${gap.char} is both required and tolerated`).toBe(false)
      }
    }
  })

  for (const [family, { required }] of Object.entries(REQUIRED.families)) {
    it(`${family} covers every required character through the face whose unicode-range names it`, () => {
      const own = faces.filter((face) => face.family === family)
      expect(own.length).toBeGreaterThan(0)
      const missing: Array<string> = []
      for (const char of [...required]) {
        const code = char.codePointAt(0) ?? 0
        for (const face of own.filter((candidate) => candidate.ranges.some(([from, to]) => code >= from && code <= to))) {
          if (!cmap(face.file).has(code)) missing.push(`${char} U+${code.toString(16).toUpperCase()} (${face.file})`)
        }
        if (!own.some((face) => face.ranges.some(([from, to]) => code >= from && code <= to))) missing.push(`${char} U+${code.toString(16).toUpperCase()} (no face)`)
      }
      expect(missing).toEqual([])
    })
  }
})
