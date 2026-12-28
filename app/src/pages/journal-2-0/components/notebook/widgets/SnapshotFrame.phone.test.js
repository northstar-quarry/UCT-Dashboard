// F2 (ruling R58, UX I-13): at phone width (<= 640px) a table's cells wrap between words and every figure stays whole, and
// a card's title row leaves room for the card's "…". jsdom computes no layout, so this reads the DECLARATIONS of the module;
// tools/mobile_audit.py at 390 px is the ground truth. Passing here is necessary, not sufficient.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pxOf } from '../../../lib/testing/cssPx'

const CSS = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgets/SnapshotFrame.module.css'), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** The body of the module's `@media (max-width: …px)` block, or '' when there is none. */
function block(css, width) {
  const at = css.indexOf(`@media (max-width: ${width}px) {`)
  if (at < 0) return ''
  let depth = 0
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') { depth -= 1; if (depth === 0) return css.slice(css.indexOf('{', at) + 1, i) }
  }
  return ''
}
/** The declarations of the first rule in `css` whose selector list names `selector` exactly. */
function rule(css, selector) {
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].split(',').map((x) => x.trim()).includes(selector)) return m[2]
  }
  return ''
}

describe('SnapshotFrame at phone width', () => {
  const phone = block(CSS, 640)

  it('the phone block exists (non-vacuity)', () => {
    expect(phone).toContain('.stats')
  })

  it('a table wraps its cells between words, and never breaks a word or a figure', () => {
    for (const cell of ['.table th', '.table td']) {
      expect(rule(phone, cell), cell).toMatch(/white-space:\s*normal/)
      expect(rule(phone, cell), cell).toMatch(/overflow-wrap:\s*normal/)
      expect(rule(phone, cell), cell).toMatch(/word-break:\s*normal/)
    }
  })

  it('a table that still does not fit scrolls inside its card, so the page never does', () => {
    expect(rule(phone, '.tableWrap')).toBe('')                               // the phone takes nothing back
    expect(rule(CSS, '.tableWrap')).toMatch(/overflow-x:\s*auto/)
  })

  it("the title row leaves room for the card's \"…\", at a finger's size on touch", () => {
    const px = (css) => pxOf(rule(css, '.frame[data-held] .head'), 'padding-right')
    expect(px(CSS)).toBeGreaterThanOrEqual(26)
    expect(px(block(CSS, 1024))).toBeGreaterThanOrEqual(40)
  })
})
