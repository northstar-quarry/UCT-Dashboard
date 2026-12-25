// Engine 152: how a plot LOOKS when the script names its look by a setting, a variable, a `? :`, a `switch` or a function,
// and the three plot styles lightweight-charts has no series for (hist-check-461, read off TradingView's own canvas).
import { describe, it, expect } from 'vitest'
import { enterMemberDoor } from './vendorHarness/ourSide.js'
import { preservePresentation } from '../../builder/presentationPreserve'
import { paintPointInk, inkPoints, pointInkOf, pointInkFieldsOf, haloReach } from '../pointInkPrimitive'
import { seriesOptionsForPlot } from '../pool'
import { createBinder } from '../binder'
import { validateDefinition } from '../defSchema'
import { createFakeChart } from './fakeChart'

const v6 = (...lines) => ['//@version=6', 'indicator("t")', ...lines].join('\n')
const rowsOf = (src) => { const d = enterMemberDoor(src); expect(d.def, JSON.stringify(d.built || {}).slice(0, 300)).toBeTruthy(); return d.def.plots }

describe('a look named by a setting or a variable is the look drawn', () => {
  const widths = (src) => rowsOf(src).map((r) => r.width)
  it('linewidth: a setting, a name, a choice, a function, a switch, arithmetic, by position', () => {
    expect(widths(v6('lw = input.int(3)', 'k = 4', 'f(a) => a + 1', 'on = input.bool(true)', 'p = input.string("Wide", options=["Wide", "Thin"])',
      's = switch p', '    "Wide" => 4', '    => 1', 'plot(close, linewidth=lw)', 'plot(close, linewidth=k)', 'plot(close, linewidth=on ? 5 : 1)',
      'plot(close, linewidth=f(2))', 'plot(close, linewidth=s)', 'plot(close, linewidth=lw + 1)', 'plot(close, "x", color.red, lw)'))).toEqual([3, 4, 5, 3, 4, 4, 3])
  })
  it('style: a name, a choice on a setting, a switch with no subject, a function, by position', () => {
    const rows = rowsOf(v6('p = input.string("Columns")', 'a = plot.style_circles', 'pick(x) => x == "Columns" ? plot.style_columns : plot.style_line',
      'c = switch', '    p == "Line" => plot.style_line', '    p == "Columns" => plot.style_area', '    => plot.style_stepline',
      'plot(close, style=a)', 'plot(close, style=p == "Columns" ? plot.style_histogram : plot.style_line)', 'plot(close, style=pick(p))', 'plot(close, style=c)',
      'plot(close, "x", color.red, 1, a)'))
    expect(rows.map((r) => r.style)).toEqual(['markers', 'histogram', 'histogram', 'area', 'markers'])
  })
  it('a mark: its shape, its place and its size', () => {
    const [r] = rowsOf(v6('up = input.bool(false)', 'st = up ? shape.triangleup : shape.xcross', 'lc = up ? location.abovebar : location.belowbar', 'sz = size.large',
      'plotshape(close > open, style=st, location=lc, size=sz)'))
    expect(r.marker).toMatchObject({ shape: 'xcross', position: 'belowBar', size: 1.5 })
  })
  it('a level: its width and its stroke', () => {
    const [, l] = rowsOf(v6('p = input.string("Dashed")', 's = p == "Dashed" ? hline.style_dashed : hline.style_dotted', 'w = input.int(3)', 'plot(close)', 'hline(5, linestyle=s, linewidth=w)'))
    expect(l).toMatchObject({ style: 'hlines', lineStyle: 'dashed', width: 3 })
  })
  it('⛔ a look that cannot be known before the chart draws keeps the default it had', () => {
    expect(widths(v6('plot(close, linewidth=close > open ? 3 : 1)'))).toEqual([undefined].map(() => widths(v6('plot(close)'))[0]))
  })
})

describe('what the member is told about a look', () => {
  const notes = (src) => (enterMemberDoor(src).def.meta.disclosures || []).map((n) => n.note).filter((n) => /default (width|style)|settings open with/.test(n))
  it('one no reader could settle is said; one written out or settled is not', () => {
    expect(notes(v6('plot(close, "A", linewidth=close > open ? 3 : 1)'))[0]).toMatch(/`A` is drawn with this chart's default width/)
    expect(notes(v6('w = input.int(3)', 'plot(close, "A", linewidth=w)', 'plot(close, "B", linewidth=2, style=plot.style_cross)'))).toEqual([])
  })
})

describe('the cross, the step between bars and its diamonds', () => {
  it('each Pine style carries what draws it', () => {
    const rows = rowsOf(v6(...['cross', 'circles', 'stepline', 'steplinebr', 'stepline_diamond', 'line'].map((s) => `plot(close, style=plot.style_${s})`),
      'plot(close, style=plot.style_cross, join=true)', 'plot(close, style=plot.style_line, join=true)'))
    const ink = ({ style, dot, stepAt, sparse, join }) => [style, dot, stepAt, sparse, join].filter((v) => v !== undefined).join(' ')
    expect(rows.map(ink)).toEqual(['markers cross', 'markers', 'stepline mid', 'stepline mid true', 'stepline diamond mid', 'line', 'markers cross true', 'line'])
  })
  it('the series draws nothing of its own where the layer draws, and keeps the dots a join runs through', () => {
    const o = (p) => { const r = seriesOptionsForPlot({ key: 'v', color: '#fff', ...p }, {}, {}); return [r.lineVisible, r.pointMarkersVisible] }
    expect(o({ style: 'markers', dot: 'cross' })).toEqual([false, false])
    expect(o({ style: 'markers', join: true })).toEqual([false, true])
    expect(o({ style: 'stepline', stepAt: 'mid' })).toEqual([false, false])
    expect(o({ style: 'stepline' })).toEqual([true, false])
    expect(pointInkOf({ style: 'stepline', stepAt: 'mid', levelOnly: true })).toBe(null)
    expect(pointInkOf({ style: 'markers', dot: 'cross', marker: { shape: 'cross' } })).toBe(null)
  })

  const canvas = () => {
    const calls = []; let path = []
    const ctx = { save() {}, restore() {}, setLineDash: (d) => calls.push(['dash', ...d]), beginPath: () => { path = [] }, moveTo: (x, y) => path.push([x, y]), lineTo: (x, y) => path.push([x, y]), closePath() {},
      fill: () => calls.push(['diamond', ctx.globalAlpha ?? 1, path[0], path[1]]), fillRect: (...r) => calls.push(['rect', ...r]), stroke: () => calls.push(['line', ctx.lineWidth, ...path]) }
    return { ctx, calls }
  }
  // 24 px a bar, the value its own height
  const pts = (vs) => inkPoints(vs.map((value, i) => ({ time: i, value })), { timeToX: (t) => 100 + 24 * t, priceToY: (v) => v, width: 900 })
  const paint = (vs, o) => { const c = canvas(); paintPointInk(c.ctx, pts(vs), { color: '#f00', spacing: 24, width: 1, ...o }); return c.calls }

  it('a cross is a plus three widths across, a width thick, centred on its value', () => {
    expect(paint([50], { ink: 'cross', width: 2 })).toEqual([['rect', 97, 49, 6, 2], ['rect', 99, 47, 2, 6]])
    expect(paint([50, NaN, 60], { ink: 'cross', width: 2 }).length).toBe(4)
  })
  it('join runs from value to value and stops at a gap, one pixel wide', () => {
    expect(paint([50, 60, NaN, 70], { ink: 'join', join: true, width: 4 })).toEqual([['line', 1, [100, 50], [124, 60]]])
  })
  it('a step changes level half way between two bars, and a plain one crosses a gap at the old level', () => {
    expect(paint([50, 60, NaN, 70], { ink: 'step', width: 2 })).toEqual([
      ['line', 2, [88, 50], [112, 50]], ['line', 2, [112, 50], [112, 60]], ['line', 2, [112, 60], [160, 60]],
      ['line', 2, [160, 60], [160, 70]], ['line', 2, [160, 70], [184, 70]]])
  })
  it('with breaks it ends half a bar after its last value', () => {
    expect(paint([50, NaN, 70], { ink: 'step', width: 2, breaks: true })).toEqual([['line', 2, [88, 50], [112, 50]], ['line', 2, [136, 70], [160, 70]]])
  })
  it('a diamond stands where its step begins, over a halo of its own colour', () => {
    const got = paint([50], { ink: 'diamond', width: 1 })
    expect(got[0]).toEqual(['diamond', 0.15, [88, 50 - haloReach(1)], [88 + haloReach(1), 50]])
    expect(got[2]).toEqual(['diamond', 1, [88, 45.25], [92.75, 50]])
  })
  it('only what is on screen is drawn, and a step line still arrives from the value before it', () => {
    const at = inkPoints([1, 2, NaN, NaN, 5, 6, NaN, NaN, 9].map((value, time) => ({ time, value })), { timeToX: (t) => (t - 3) * 10, priceToY: (v) => v, width: 20 })
    expect(at.map((p) => p.i)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].slice(0, at.length))
    expect(at[0].i).toBe(1)
  })
  it('a point keeps its own colour', () => {
    const { ctx } = canvas(); const seen = []
    ctx.fillRect = () => seen.push(ctx.fillStyle)
    paintPointInk(ctx, [{ i: 0, x: 0, y: 0, color: '#0f0' }, { i: 1, x: 9, y: 0 }], { ink: 'cross', color: '#f00', width: 1 })
    expect(seen).toEqual(['#0f0', '#0f0', '#f00', '#f00'])
  })

  const BARS = Array.from({ length: 4 }, (_, i) => ({ t: 1700000000 + i * 60, c: 10 + i }))
  const harness = () => {
    const fake = createFakeChart(), binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const run = (plot) => binder.sync({ enabled: true, instances: [{ instanceId: 'a', defId: 'd', inputs: {} }], bars: BARS, adjustTime: (t) => t, plan: { fresh: true },
      applyData: (series, data) => series.setData(data), resolvePlacement: () => ({ paneIndex: 1, scaleId: 's', scaleOptions: {} }),
      registry: { getDefinition: () => ({ id: 'd', schemaVersion: 2, label: 'd', inputs: [], plots: [{ key: 'v', label: 'V', color: '#2962FF', legend: { decimals: 2 }, ...plot }] }),
        computeFor: () => ({ v: [3, 4, 5, 6] }), hasAnyFinite: () => true, columnKeys: () => ['v'] } })
    return { run, count: (m) => fake.calls.filter((c) => c.method === m).length }
  }
  it('the layer is attached once, and gone when the plot is drawn another way', () => {
    const { run, count } = harness()
    run({ style: 'stepline', stepAt: 'mid' }); run({ style: 'stepline', stepAt: 'mid' })
    expect([count('attachPrimitive'), count('detachPrimitive')]).toEqual([1, 0])
    run({ style: 'line' })
    expect(count('detachPrimitive')).toBe(1)
  })

  it('the schema takes each field only on the shape that draws it, and a restyle drops what no longer fits', () => {
    const errs = (plot) => validateDefinition({ id: 'u_a', schemaVersion: 2, label: 'a', inputs: [], compute: { kind: 'native' }, plots: [{ key: 'v', label: 'V', color: '#2962FF', ...plot }] }).errors.filter((e) => /\.(dot|stepAt|join):/.test(e))
    expect(errs({ style: 'markers', dot: 'cross', join: true })).toEqual([])
    expect(errs({ style: 'stepline', dot: 'diamond', stepAt: 'mid' })).toEqual([])
    expect(errs({ style: 'line', dot: 'cross', stepAt: 'mid', join: true }).length).toBe(3)
    expect(errs({ style: 'stepline', dot: 'cross', stepAt: 'end' }).length).toBe(2)
    expect(pointInkFieldsOf({ dot: 'cross', stepAt: 'mid', join: true }, 'line')).toEqual({})
    const kept = (style) => preservePresentation({ plots: [{ key: 'v', style }] }, { plots: [{ key: 'v', style: 'markers', dot: 'cross', join: true }] }).doc.plots[0]
    expect(kept('markers')).toMatchObject({ dot: 'cross', join: true })
    expect(kept('line')).toEqual({ key: 'v', style: 'line' })
  })
})
