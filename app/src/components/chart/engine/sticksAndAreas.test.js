// app/src/components/chart/engine/sticksAndAreas.test.js — engine 152
//
// ⭐⭐ HOW TRADINGVIEW DRAWS A HISTOGRAM, AN AREA, AND A BAND BETWEEN TWO LEVELS (hist-check-475 to 488, NYSE:RDDT 1D, pictures at
// 5, 14 and 30 px a bar). The coordinates below are worked out by hand from the rule, never read from the engine.
import { describe, it, expect } from 'vitest'
import { translatePine } from './ast/pine.js'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { validateDefinition } from './defSchema'
import { paintPointInk, pointInkOf, inkScalesBase, inkBaseOf } from './pointInkPrimitive'
import { poolKey, seriesOptionsForPlot } from './pool'
import { createFillPrimitive } from './fillPrimitive'

/** A canvas that only writes down what it is asked to fill and stroke. */
function paper() {
  const did = []
  let path = []
  const ctx = {
    fillStyle: null, strokeStyle: null, lineWidth: 1,
    save() {}, restore() {}, setLineDash() {}, beginPath() { path = [] }, closePath() {},
    moveTo(x, y) { path.push([x, y]) }, lineTo(x, y) { path.push([x, y]) },
    fillRect(x, y, w, h) { did.push(['rect', ctx.fillStyle, x, y, w, h]) },
    fill() { did.push(['fill', ctx.fillStyle, path.slice()]) },
    stroke() { did.push(['stroke', ctx.strokeStyle, ctx.lineWidth, path.slice()]) },
  }
  return { ctx, did }
}
const pts = (list) => list.map(([x, y, color], i) => ({ i, x, y, ...(color ? { color } : {}) }))
const HEAD = '//@version=6\nindicator("s", overlay = false)\n'
const door = (body) => memberPaneDefinition({ source: HEAD + body, id: 'u_ink', name: 's' })
const plotsOf = (body) => { const d = door(body); expect(d.ok, d.reason).toBe(true); return d.definition.plots }

describe('a histogram\'s sticks', () => {
  it('each is `linewidth` pixels wide at any zoom, from the base to the value, in its own bar\'s colour', () => {
    for (const spacing of [5, 14, 30]) {
      const { ctx, did } = paper()
      paintPointInk(ctx, pts([[100, 40], [114, 90, 'red'], [128, null]]), { ink: 'sticks', color: 'blue', width: 4, baseY: 60, spacing, ratio: 1 })
      expect(did).toEqual([['rect', 'blue', 98, 40, 4, 20], ['rect', 'red', 112, 60, 4, 30]])
    }
  })
  it('a value on the base draws nothing, and neither does a base the scale cannot place', () => {
    const { ctx, did } = paper()
    paintPointInk(ctx, pts([[10, 60]]), { ink: 'sticks', color: 'blue', width: 1, baseY: 60, ratio: 1 })
    paintPointInk(ctx, pts([[10, 20]]), { ink: 'sticks', color: 'blue', width: 1, baseY: null, ratio: 1 })
    expect(did).toEqual([])
  })
  it('`plot.style_columns` stays the wide one', () => {
    const [a, b] = plotsOf('plot(close - open, "h", style = plot.style_histogram, linewidth = 3)\nplot(open - close, "c", style = plot.style_columns, linewidth = 3)\n')
    expect([a.style, a.bars, pointInkOf(a), poolKey(a)]).toEqual(['histogram', 'width', 'sticks', 'line'])
    expect([b.style, b.bars, pointInkOf(b), poolKey(b)]).toEqual(['histogram', undefined, null, 'histogram'])
  })
})

describe('an area', () => {
  const o = { ink: 'area', color: 'blue', width: 2, baseY: 100, ratio: 1 }
  it('one flat colour down to the base with the line over it; a stretch takes the colour of the bar it runs into', () => {
    const { ctx, did } = paper()
    paintPointInk(ctx, pts([[10, 50], [20, 60], [30, 40, 'red']]), o)
    expect(did).toEqual([
      ['fill', 'blue', [[10, 100], [10, 50], [20, 60], [20, 100]]], ['stroke', 'blue', 2, [[10, 50], [20, 60]]],
      ['fill', 'red', [[20, 100], [20, 60], [30, 40], [30, 100]]], ['stroke', 'red', 2, [[20, 60], [30, 40]]],
    ])
  })
  it('a gap is bridged, or left open by `style_areabr`', () => {
    const list = pts([[10, 50], [20, 60], [30, null], [40, 40], [50, 45]])
    const whole = paper(), broken = paper()
    paintPointInk(whole.ctx, list, o)
    paintPointInk(broken.ctx, list, { ...o, breaks: true })
    expect(whole.did.filter((d) => d[0] === 'fill').map((d) => d[2].map((p) => p[0]))).toEqual([[10, 10, 20, 40, 50, 50]])
    expect(broken.did.filter((d) => d[0] === 'fill').map((d) => d[2].map((p) => p[0]))).toEqual([[10, 10, 20, 20], [40, 40, 50, 50]])
  })
  it('the script\'s `histbase` is its base, zero without one', () => {
    const [a, b] = plotsOf('plot(close, "a", style = plot.style_area, histbase = 50)\nplot(open, "b", style = plot.style_areabr)\n')
    expect([a.style, a.fillTo, inkBaseOf(a)]).toEqual(['area', 'base', 50])
    expect([b.style, b.fillTo, inkBaseOf(b), b.sparse]).toEqual(['area', 'base', 0, true])
  })
})

describe('what counts in the scale', () => {
  const own = () => ({ priceRange: { minValue: 50, maxValue: 51 } })
  const range = (plot) => seriesOptionsForPlot({ key: 'v', color: '#112233', ...plot }, {}).autoscaleInfoProvider(own).priceRange
  it('the base of a histogram and of an area does; an area with breaks leaves it out', () => {
    expect(range({ style: 'histogram', bars: 'width' })).toEqual({ minValue: 0, maxValue: 51 })
    expect(range({ style: 'area', fillTo: 'base', base: 60 })).toEqual({ minValue: 50, maxValue: 60 })
    expect(range({ style: 'area', fillTo: 'base', sparse: true })).toEqual({ minValue: 50, maxValue: 51 })
    expect(inkScalesBase({ style: 'line' })).toBe(false)
  })
  it('and it does so beside the levels of the same pane', () => {
    const r = range({ style: 'area', fillTo: 'base', autoscaleNear: { levels: [70], reach: 1 } })
    expect(r).toEqual({ minValue: 0, maxValue: 70 })
  })
})

describe('a band between two levels', () => {
  const TWO = 'plot(close, "c")\na = hline(1)\nb = hline(2)\n'
  it('named without a colour it is TradingView\'s blue, solid, across the whole pane', () => {
    const band = plotsOf(`${TWO}fill(a, b)\n`).find((p) => p.fill)
    expect([band.fillColor.toUpperCase(), band.fillOpacity, band.fill.across]).toEqual(['#2962FF', 1, true])
  })
  it('one whose colour changes bar by bar is drawn, from a column of its own, and stops at the newest bar', () => {
    const plots = plotsOf(`${TWO}fill(a, b, color = close > open ? color.new(color.green, 80) : color.new(color.red, 80))\n`)
    const band = plots.find((p) => p.fill)
    expect([band.fill.colorUp, band.fill.colorDown, band.fill.across]).toEqual(['#4CAF50', '#F23645', undefined])
    const rule = plots.find((p) => `column:${p.key}` === band.fill.colorMode)
    expect(rule && rule.key !== band.key && rule.key !== band.fill.with).toBe(true)
    expect(new Set(plots.map((p) => p.key)).size).toBe(plots.length)
  })
  it('a colour its rule reads from a setting keeps that setting', () => {
    const d = door(`${TWO}n = input.float(20, "Line")\nfill(a, b, color = close > n ? color.green : color.red)\n`)
    expect(d.definition.inputs.some((i) => i.label === 'Line')).toBe(true)
  })
  it('across the pane: one rectangle from edge to edge, the same one while nothing moves', () => {
    const f = createFillPrimitive({ upper: [NaN, 2], lower: [NaN, 1], times: [1, 2], color: '#2962FF', opacity: 1, across: true })
    const rects = []
    const ctx = { save() {}, restore() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {}, moveTo: (x, y) => rects.push([x, y]), lineTo: (x, y) => rects.push([x, y]) }
    f.primitive.attached({ series: { priceToCoordinate: (p) => 100 - 10 * p, priceScale: () => ({ options: () => ({ mode: 0 }) }) },
      chart: { timeScale: () => ({ width: () => 640, timeToCoordinate: (t) => t }) }, requestUpdate() {} })
    const view = f.primitive.paneViews()[0].renderer()
    view.draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 640, height: 200 } }) })
    const xs = rects.map((p) => p[0]), ys = rects.map((p) => p[1])
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([0, 640, 80, 90])
  })
})

describe('the document', () => {
  it('the new fields are refused on a shape that does not draw them', () => {
    const def = door('plot(close - open, "h", style = plot.style_histogram)\n').definition
    expect(validateDefinition(def).ok).toBe(true)
    const wrong = (patch) => validateDefinition({ ...def, plots: [{ ...def.plots[0], ...patch }, ...def.plots.slice(1)] }).ok
    expect(wrong({ style: 'line' })).toBe(false)
    expect(wrong({ bars: 'slot' })).toBe(false)
    expect(wrong({ bars: undefined, fillTo: 'base' })).toBe(false)
  })
  it('the reader says it of the three styles and of no other', () => {
    const of = (style) => (translatePine(`${HEAD}plot(close, style = plot.${style})\n`, { strict: true }).outputs[0].presentation)
    expect([of('style_histogram').bars, of('style_columns').bars, of('style_line').bars]).toEqual(['width', undefined, undefined])
    expect([of('style_area').fillTo, of('style_areabr').fillTo, of('style_line').fillTo]).toEqual(['base', 'base', undefined])
  })
})
