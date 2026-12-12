// ⭐⭐ (2026-12-11, lane V, visual quality) ONE OPACITY PER BACKGROUND SHADE, NEVER TWO MULTIPLIED.
//
// The door writes a background shade as `set_paint {channel: 'bgcolor', color: '#08998133'}`: a colour that already
// carries its own alpha (0x33 = 20%). `signalPaintsFor` then stored the paint with `opacity: 0.2` as well, and the
// chart multiplies the two, so the shade drew at 4% (0x26 colours at 3%). Dev set A graded it invisible on
// multi_part-001, multi_part-009, breadth-021, ambiguous_clarify-006 and style_heavy-019.
//
// The rail reads the colour the chart DRAWS (`binder.paintColoursFor`, the function the bgcolor layer paints with),
// not the stored fields, so a fix that moved the multiply elsewhere would still turn it red.
import { describe, it, expect } from 'vitest'
import { signalPaintsFor, signalBgPaintOf, SIGNAL_BG_OPACITY, SIGNAL_BG_MIN_OPACITY, NO_PAINT } from '../authoringIntent'
import { paintColoursFor } from '../../engine/binder'
import { bindingKey } from '../../engine/pool'

/** The alpha (0..1) of the colour the chart paints on a TRUE bar of the shade `bgcolor`. */
function drawnAlpha(bgcolor) {
  const [paint] = signalPaintsFor('sig', { bgcolor })
  const col = [1, 0, 1]
  const out = paintColoursFor(paint, 'i', new Map([[bindingKey('i', 'sig'), col]]), col.length)
  const c = out[0]
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c)
  if (hex) return hex[2] ? parseInt(hex[2], 16) / 255 : 1
  const m = /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c)
  if (m) return m[1] === undefined ? 1 : parseFloat(m[1])
  throw new Error(`unparsed colour ${c}`)
}

describe('a background shade the door writes is drawn at ONE opacity', () => {
  it('THE FINDING: a colour with its own alpha (#08998133, 20%) is drawn at that alpha, not 20% of it', () => {
    expect(drawnAlpha('#08998133')).toBeCloseTo(0.2, 2)
  })

  it('THE FINDING: #..26 (15%) draws at 15%, never at 3%', () => {
    expect(drawnAlpha('#F2364526')).toBeCloseTo(0.15, 2)
  })

  it('rgba() with its own alpha is the same rule', () => {
    expect(drawnAlpha('rgba(242, 54, 69, 0.3)')).toBeCloseTo(0.3, 2)
  })

  it('THE FLOOR: a shade fainter than the floor is drawn at the floor, never invisibly', () => {
    expect(drawnAlpha('#0899810A')).toBeCloseTo(SIGNAL_BG_MIN_OPACITY, 2)
    expect(SIGNAL_BG_MIN_OPACITY).toBeGreaterThanOrEqual(0.1)
  })

  it('CONTROL: an opaque colour keeps the house translucency (SIGNAL_BG_OPACITY), as before', () => {
    expect(drawnAlpha('#089981')).toBeCloseTo(SIGNAL_BG_OPACITY, 2)
    expect(SIGNAL_BG_OPACITY).toBeLessThanOrEqual(0.5)
  })

  it('CONTROL: a member who asked for a strong shade (60%) gets 60%, not the default', () => {
    expect(drawnAlpha('#08998199')).toBeCloseTo(0.6, 2)
  })

  it('the stored paint is the opaque hue at the colour\'s own opacity, false bars unpainted', () => {
    const [p] = signalPaintsFor('sig', { bgcolor: '#08998133' })
    expect(p).toEqual({ kind: 'bgcolor', title: 'Signal background', colorMode: 'column:sig',
      colorUp: '#089981', colorDown: NO_PAINT, opacity: 0.2 })
  })

  it('a colour it cannot parse is kept exactly as before', () => {
    expect(signalBgPaintOf('transparent')).toEqual({ colorUp: 'transparent', opacity: SIGNAL_BG_OPACITY })
    expect(signalBgPaintOf('red')).toEqual({ colorUp: 'red', opacity: SIGNAL_BG_OPACITY })
    expect(signalBgPaintOf('#00000000')).toEqual({ colorUp: '#00000000', opacity: SIGNAL_BG_OPACITY })
  })

  it('a candle colour (barcolor) is untouched: it has no paint opacity to compound', () => {
    const [bar] = signalPaintsFor('sig', { barcolor: '#08998133' })
    expect(bar.colorUp).toBe('#08998133')
    expect(bar.opacity).toBeUndefined()
  })
})
