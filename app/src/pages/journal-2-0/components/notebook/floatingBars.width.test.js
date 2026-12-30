// A small bar that floats at the caret is placed from its own width. A fixed box without a width of its own is only as wide as the
// room right of where it stands, so near the right edge the bar was measured squeezed, placed from that, and stood on two or three
// lines or off the screen (2026-12-28). Its width may not depend on its place.
import { expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const HERE = join(globalThis.process.cwd(), 'src/pages/journal-2-0/components/notebook')
const bars = readdirSync(HERE)
  .filter((f) => f.endsWith('.jsx') && !f.includes('.test.') && existsSync(join(HERE, f.replace('.jsx', '.module.css'))))
  .filter((f) => /\bbar\.offsetWidth\b/.test(readFileSync(join(HERE, f), 'utf8')))
const barRule = (f) => /(?:^|\})\s*\.bar\s*\{([^}]*)\}/.exec(readFileSync(join(HERE, f.replace('.jsx', '.module.css')), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] || ''

it('finds the bars (control)', () => {
  expect(bars).toEqual(expect.arrayContaining(['AlertPhraseMenu.jsx', 'LinkPasteMenu.jsx', 'ScreenshotTagOffer.jsx', 'TableToolbar.jsx']))
})
it.each(bars)('%s: as wide as what is in it, and never wider than the screen', (f) => {
  expect(barRule(f)).toMatch(/position: fixed;/)
  expect(barRule(f)).toMatch(/[^-]width: max-content;/)
  expect(barRule(f)).toMatch(/max-width: calc\(100vw - \d+px\);/)
})
