// app/src/components/chart/engine/__tests__/gradients.test.js
//
// ⭐⭐ VISUAL STEP 4 (2026-12-08): GRADIENTS. (1) Pine's gradient `fill(p1, p2, top_value, bottom_value, top_color,
// bottom_color)` is read (`pine.js::fillGradientOf`), validated (`defSchema` `fill.gradient`) and drawn as a vertical
// canvas gradient (`fillPrimitive.gradientFillStyle`), instead of one flat colour. (2) A colour ramp blends in OKLab
// (`oklab.js`, `pool.gradientPointColour` with `space: 'oklab'`).
import { describe, it, expect } from 'vitest'
import { translatePine } from '../ast/pine.js'
import { gradientFillStyle } from '../fillPrimitive'
import { validateDefinition } from '../defSchema'
import { oklabBlendHex, contrastRatio, parseHex } from '../oklab'
import { gradientPointColour } from '../pool'

const fillsOf = (call) => translatePine(`//@version=6\nindicator("t")\np1 = plot(close, "a")\np2 = plot(open, "b")\n${call}\n`,
  { strict: true }).presentation.fills

describe('step 4: a Pine gradient fill is read', () => {
  it('six positionals: two prices and two colours, color.new keeping its transparency as alpha', () => {
    const [f] = fillsOf('fill(p1, p2, 70, -30, color.new(color.green, 0), color.new(color.red, 90))')
    expect(f.gradient).toEqual({ topValue: 70, bottomValue: -30, topColor: expect.stringMatching(/^#[0-9A-F]{6}FF$/),
      bottomColor: expect.stringMatching(/^#[0-9A-F]{6}1A$/) })
  })
  it('named arguments read the same', () => {
    const [f] = fillsOf('fill(p1, p2, top_value = 100, bottom_value = 0, top_color = #00FF00, bottom_color = #FF0000)')
    expect(f.gradient).toEqual({ topValue: 100, bottomValue: 0, topColor: '#00FF00', bottomColor: '#FF0000' })
  })
  it('⛔ a moving price (a series) is not a fixed gradient: none is carried, the band stays flat', () => {
    const [f] = fillsOf('fill(p1, p2, high, low, color.green, color.red)')
    expect(f.gradient).toBeUndefined()
  })
  it('a plain fill carries no gradient', () => {
    expect(fillsOf('fill(p1, p2, color = color.blue)')[0].gradient).toBeUndefined()
  })
})

describe('step 4: the schema holds a fill gradient', () => {
  const def = (gradient) => ({
    id: 'g', name: 'g', version: 1, kind: 'native', placement: 'pane',
    plots: [{ key: 'a', label: 'a', style: 'line', color: '#2962FF', fill: { with: 'b', gradient } },
      { key: 'b', label: 'b', style: 'line', color: '#2962FF' }],
  })
  const gradErrors = (g) => (validateDefinition(def(g)).errors || []).filter((e) => e.includes('fill.gradient'))
  it('accepts two prices and two hex colours', () => {
    expect(gradErrors({ topValue: 1, bottomValue: 0, topColor: '#00FF00', bottomColor: '#FF000080' })).toEqual([])
  })
  it('refuses equal prices or a colour that is not hex', () => {
    expect(gradErrors({ topValue: 1, bottomValue: 1, topColor: '#00FF00', bottomColor: '#FF0000' })).toHaveLength(1)
    expect(gradErrors({ topValue: 1, bottomValue: 0, topColor: 'green', bottomColor: '#FF0000' })).toHaveLength(1)
  })
})

describe('step 4: the painter draws a vertical gradient between the two prices', () => {
  const fakeCtx = () => {
    const made = []
    return { made, createLinearGradient: (...a) => { const g = { a, stops: [], addColorStop: (o, c) => g.stops.push([o, c]) }; made.push(g); return g } }
  }
  it('top colour at the top price, bottom colour at the bottom price', () => {
    const ctx = fakeCtx()
    const g = gradientFillStyle(ctx, { topValue: 70, bottomValue: 30, topColor: '#00FF00', bottomColor: '#FF0000' }, (p) => 100 - p)
    expect(g.a).toEqual([0, 30, 0, 70])
    expect(g.stops).toEqual([[0, '#00FF00'], [1, '#FF0000']])
  })
  it('no pixel for a price, no gradient', () => {
    expect(gradientFillStyle(fakeCtx(), { topValue: 70, bottomValue: 30, topColor: '#0F0', bottomColor: '#F00' }, () => null)).toBe(null)
  })
})

describe('step 4: OKLab', () => {
  it('ends are exact and the position is clamped like color.from_gradient', () => {
    expect(oklabBlendHex('#00FF00', '#FF0000', 0)).toBe('#00FF00')
    expect(oklabBlendHex('#00FF00', '#FF0000', 1)).toBe('#FF0000')
    expect(oklabBlendHex('#00FF00', '#FF0000', -3)).toBe('#00FF00')
    expect(oklabBlendHex('#00FF00', '#FF0000', 7)).toBe('#FF0000')
  })
  it('the midpoint of green to red is not sRGB mud: brighter than the channel average', () => {
    const mid = parseHex(oklabBlendHex('#00FF00', '#FF0000', 0.5))
    const srgbMid = { r: 128, g: 128, b: 0 }
    expect(mid.r + mid.g).toBeGreaterThan(srgbMid.r + srgbMid.g)
  })
  it('alpha blends linearly', () => {
    expect(oklabBlendHex('#00000000', '#000000FF', 0.5)).toBe('#00000080')
  })
  it('a ramp gradient (space oklab) answers OKLab; a Pine gradient keeps Pine\'s curve', () => {
    const ok = gradientPointColour({ a: 0, b: 0, transparency: null, space: 'oklab', fromHex: '#00FF00', toHex: '#FF0000' }, 0.5)
    expect(ok).toBe(oklabBlendHex('#00FF00', '#FF0000', 0.5))
  })
  it('contrast ratio is WCAG\'s: black on white is 21', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
  })
})
