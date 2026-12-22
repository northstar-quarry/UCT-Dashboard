// ⭐⭐ (2026-12-22, set d long_conversation-D005: "OBV new high" triangles above an OBV line in its own pane, none to be seen on
// XLE) A MARK STANDS ON ITS LINE'S VALUE NOW. The painter kept each bar's value until the number of bars or the last date
// changed; when the deep history landed, OBV started years earlier, every value moved and neither of those did, so the marks
// were painted 380 px under the pane. Driven through the REAL binder on a REAL lightweight-charts chart: where the marks are
// painted after a change is held to where a chart that never held the old values paints them.
import { describe, it, expect, beforeAll } from 'vitest'
import * as LWC from 'lightweight-charts'
import { createBinder } from '../binder'

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 800, height: 400 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 800 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 400 }, configurable: true })
})

const N = 120
const T = (i) => 1_700_000_000 + i * 86_400
const BARS = Array.from({ length: N }, (_, i) => ({ t: T(i), o: 200, h: 202, l: 199, c: 201, v: 1 }))
const col = (f) => Float64Array.from({ length: N }, (_, i) => f(i))
const MARKED = [20, 60, N - 1]
const FLAG = col((i) => (MARKED.includes(i) ? 1 : 0))
const DEF = { id: 'own_marks', schemaVersion: 1, version: 1, label: 'Own marks', inputs: [], compute: { kind: 'script', source: 'x' }, plots: [
  { key: 'ln', label: 'Line', style: 'line', color: '#2962FF', width: 1 },
  { key: 'mk', label: 'Mark', style: 'markers', color: '#fdd835', width: 1, marker: { shape: 'triangleDown', position: 'aboveBar' } }] }

/** The binder on a real chart, the indicator in a pane of its own. `painted()`: [x, y] of every mark, as painted. */
function chartOf(line, inputs = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = LWC.createChart(el, { width: 800, height: 400 })
  const candles = chart.addSeries(LWC.CandlestickSeries, {}, 0)
  candles.setData(BARS.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })))
  const prims = []
  let reads = 0
  const add = chart.addSeries.bind(chart)
  chart.addSeries = (...a) => {
    const s = add(...a), attach = s.attachPrimitive.bind(s), data = s.data.bind(s)
    s.attachPrimitive = (p) => {
      const on = p.attached
      // the painter's own reads of its line, counted (LWC hands the primitive this same series object)
      p.attached = (param) => on({ ...param, series: new Proxy(param.series, { get: (t, k) => (k === 'data' ? () => { reads += 1; return data() } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) })
      prims.push(p)
      return attach(p)
    }
    return s
  }
  const now = { line, inputs, plan: { fresh: true } }
  const registry = { getDefinition: (id) => (id === DEF.id ? DEF : null), hasAnyFinite: () => true, columnKeys: (x) => x.plots.map((p) => p.key),
    computeFor: (_d, _b, inp) => ({ ln: typeof now.line === 'function' ? now.line(inp) : now.line, mk: FLAG }) }
  const binder = createBinder({ chart, LWC })
  const sync = (next = {}) => {
    Object.assign(now, next)
    binder.sync({ enabled: true, instances: [{ instanceId: 'inst:own_marks:1', defId: DEF.id, inputs: now.inputs }], registry, bars: BARS, adjustTime: (t) => t, plan: now.plan,
      // the chart's own rule (`StockChart._applyData`): the newest point alone on a live tick, else every point
      applyData: (series, data) => { if (now.plan.incr) series.update({ ...data[data.length - 1] }); else series.setData(data) },
      paneLayout: { priceIndex: 0 }, priceSeries: () => candles, createSeriesMarkers: (s, m) => LWC.createSeriesMarkers(s, m),
      resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: {}, autoscale: 'default', lastValue: true }) })
  }
  sync()
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: N - 1 })
  const painted = () => {
    const at = []
    const g = new Proxy({}, { get: (_t, k) => (k === 'beginPath' ? () => at.push([]) : k === 'moveTo' || k === 'lineTo' ? (x, y) => at[at.length - 1].push([x, y]) : () => {}), set: () => true })
    for (const p of prims) for (const v of p.paneViews()) v.renderer().draw({ useMediaCoordinateSpace: (f) => f({ context: g, mediaSize: { width: 800, height: 200 } }) })
    return at.filter((a) => a.length).map((a) => [Math.round(a.reduce((s, q) => s + q[0], 0) / a.length), Math.round(Math.max(...a.map((q) => q[1])) * 10) / 10])
  }
  const lineAt = (i) => binder.bindings().find((b) => b.plotKey === 'ln').series.priceToCoordinate((typeof now.line === 'function' ? now.line(now.inputs) : now.line)[i])
  return { chart, sync, painted, lineAt, reads: () => reads }
}

const NEAR = col((i) => 1e9 + i * 1e6)
const held = (c, want, line) => {
  const got = c.painted()
  expect(got).toHaveLength(MARKED.length)
  expect(got).toEqual(chartOf(want).painted())
  MARKED.forEach((i, k) => {                              // and by the scale: just above its line, in the pane
    expect(c.lineAt(i) - got[k][1]).toBeGreaterThan(0)
    expect(c.lineAt(i) - got[k][1]).toBeLessThan(25)
  })
  expect(line).not.toEqual(want)
}

describe('a mark stands on its line\'s value now, not on one it had', () => {
  it('⭐⭐ THE CASE: the deep history lands, so a running total starts years earlier; the same bars, every value moved', () => {
    const c = chartOf(NEAR)
    c.painted()
    const deep = col((i) => 3.3e9 + i * 1e6 + (i % 7) * 3e6)
    c.sync({ line: deep })
    held(c, deep, NEAR)
  })
  it('a changed setting', () => {
    const line = (inp) => col((i) => (inp.len || 10) * (50 + Math.sin(i / 9) * 20))
    const c = chartOf(line, { len: 10 })
    c.painted()
    c.sync({ inputs: { len: 40 } })
    held(c, line({ len: 40 }), line({ len: 10 }))
  })
  it('a moving live bar: the mark on it goes with it, tick by tick', () => {
    const c = chartOf(NEAR)
    c.painted()
    for (const last of [1.2e9, 0.95e9]) {
      const tick = NEAR.slice()
      tick[N - 1] = last
      c.sync({ line: tick, plan: { incr: true } })
      held(c, tick, NEAR)
    }
  })
  it('⛔ a pan or a zoom reads nothing again: the line is read once until its data changes', () => {
    const c = chartOf(NEAR)
    c.painted()
    const first = c.reads()
    expect(first).toBeGreaterThan(0)
    for (let k = 0; k < 20; k += 1) { c.chart.timeScale().setVisibleLogicalRange({ from: k, to: N - 1 - k }); expect(c.painted().length).toBeGreaterThan(0) }
    expect(c.reads()).toBe(first)
    c.sync({ line: col((i) => 5e9 + i) })
    c.painted(); c.painted()
    expect(c.reads()).toBe(first + 1)
  })
})
