# Bundled fonts

The WOFF2 files in `public/fonts/` are subsets of fonts licensed under the SIL Open Font License 1.1. Each licence text sits next to this file.

| Family | Weights | Licence text | Source |
|---|---|---|---|
| DotGothic16 | 400 | `OFL-DotGothic16.txt` | google/fonts `ofl/dotgothic16` |
| Noto Sans JP | 400, 700 | `OFL-NotoSansJP.txt` | google/fonts `ofl/notosansjp` (variable font, instanced at each weight) |
| JetBrains Mono | 400, 600 | `OFL-JetBrainsMono.txt` | google/fonts `ofl/jetbrainsmono` (variable font, instanced at each weight) |

Glyph sets (fontTools `subset`, WOFF2, hinting dropped):

- DotGothic16: ASCII, JIS X 0208 rows 1-8 (symbols, kana), and every non-ASCII character in the UX string table (`docs/ux/90-strings.md`) and in this repository's sources.
- Noto Sans JP: the same, plus the Joyo kanji in the BMP (Unicode Unihan `kJoyoKanji`), the CJK ideographs in the item and effect display names of `@nerima-games/mc-kernel` and in `@nerima-games/mx-ui`'s language table, fullwidth forms and Latin-1. Four files per weight split by unicode-range: `a` everything outside U+4E00-9FFF, `b` U+4E00-5FFF, `c` U+6000-77FF, `d` U+7800-9FFF.
- JetBrains Mono: Latin-1, common punctuation and arrows, and U+25B8, U+25C2, U+25B2 and U+203A.

DotGothic16 and Noto Sans JP lack U+25B8 and U+25C2, and DotGothic16 also lacks U+2713; those characters use the fallback font, except that JetBrains Mono carries U+25B8 and U+25C2. `test/fixtures/bundled-font-required-chars.json` lists the characters each family must cover and these tolerated gaps with reasons; `test/bundled-font-coverage.test.ts` checks the list against the bundled files.
