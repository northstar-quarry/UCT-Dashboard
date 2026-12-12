// ⭐⭐ (2026-12-11, lane V, visual quality) A LEVEL THE MEMBER TYPED IS A LINE THEY CAN SEE, ON EITHER THEME.
//
// The Levels guide (`buildDefinition`'s one `hlines` plot, minted for the Builder sheet and the door's
// `set_levels` alike) was `rgba(255,255,255,0.12)`. Dev set A graded it "very faint" on house_gallery-006,
// house_gallery-012, volume-006 and breadth-006. The rail composites the guide's colour over each chart
// background and asks for a WCAG contrast a reader can see, so any future faint default turns it red.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { buildDefinition } from '../BuilderSheet'
import { LEVELS_GUIDE } from '../buildDefinition'
import { evaluateFormula } from '../FormulaField'
import { BUILDER_INPUT_SCOPE } from '../builderInputs'

const DARK = [0x13, 0x17, 0x22]   // the dark chart's background
const LIGHT = [0xff, 0xff, 0xff]  // the light chart's background
const MIN_CONTRAST = 3            // WCAG's floor for a graphical object a reader must see

function rgbaOf(c) {
  const h = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c)
  if (h) return [parseInt(h[1].slice(0, 2), 16), parseInt(h[1].slice(2, 4), 16), parseInt(h[1].slice(4, 6), 16), h[2] ? parseInt(h[2], 16) / 255 : 1]
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c)
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]]
  throw new Error(`unparsed colour ${c}`)
}
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** The contrast of colour `c` painted over background `bg`. */
function contrastOn(c, bg) {
  const [r, g, b, a] = rgbaOf(c)
  const shown = [r, g, b].map((v, i) => v * a + bg[i] * (1 - a))
  const [hi, lo] = [lum(shown), lum(bg)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function rsiWithLevels(levels) {
  const source = 'rsi(close, 14)'
  const ev = evaluateFormula(source, BUILDER_INPUT_SCOPE)
  return buildDefinition({ defId: 'u_levelsguide01', name: 'RSI', source, ast: parseFormula(source).ast,
    mode: ev.verdict.mode, readback: ev.readback, levels })
}

describe('the Levels guide is drawn where a member can see it', () => {
  it('THE FINDING: the guide a build carries reads on the DARK chart', () => {
    const guide = rsiWithLevels([70, 30]).plots.find((p) => p.style === 'hlines')
    expect(guide.levels).toEqual([70, 30])
    expect(contrastOn(guide.color, DARK)).toBeGreaterThanOrEqual(MIN_CONTRAST)
  })

  it('THE FINDING: and on the LIGHT chart', () => {
    const guide = rsiWithLevels([1]).plots.find((p) => p.style === 'hlines')
    expect(contrastOn(guide.color, LIGHT)).toBeGreaterThanOrEqual(MIN_CONTRAST)
  })

  it('CONTROL: the instrument fails the old 12% white guide on both themes', () => {
    expect(contrastOn('rgba(255,255,255,0.12)', DARK)).toBeLessThan(MIN_CONTRAST)
    expect(contrastOn('rgba(255,255,255,0.12)', LIGHT)).toBeLessThan(MIN_CONTRAST)
  })

  it('it stays a quiet guide: one pixel, dashed, a context role', () => {
    expect(LEVELS_GUIDE).toMatchObject({ width: 1, lineStyle: 'largeDashed', role: 'context' })
  })
})
