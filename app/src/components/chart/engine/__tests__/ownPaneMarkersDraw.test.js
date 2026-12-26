// (2026-12-22) A SCRIPT'S MARKERS IN ITS OWN LOWER PANE DRAW. Three ways they did not, each driven here through the REAL
// binder on a REAL lightweight-charts chart:
//   A. the pane stands ABOVE the price pane (the member moved it up): the chart's first pane was taken for the price
//      pane, so the marks were drawn on the candles;
//   B. a marker AT A VALUE (`position: 'value'`, `plots[].marker.at`): its own series holds 1 where it marks, so the pane
//      was scaled 0..1 (or to the sibling line alone) and a mark at 70 stood off the pane;
//   C. a value the legend shows and the chart does not draw (`readingOnly`) was taken for the line a marker stands on.
import { describe, it, expect, beforeAll } from 'vitest'
import * as LWC from 'lightweight-charts'
import { createBinder, eventGlyphHosts, glyphStandColumn } from '../binder'
import { engineChips } from '../readout'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 800, height: 400 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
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
const BARS = Array.from({ length: N }, (_, i) => ({ t: T(i), o: 200 + i, h: 202 + i, l: 199 + i, c: 201 + i, v: 1 }))
const CANDLES = BARS.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }))
const col = (f) => Float64Array.from({ length: N }, (_, i) => f(i))
const MARKED = [20, 60, 100]
const FLAG = col((i) => (MARKED.includes(i) ? 1 : 0))
const AT70 = col((i) => (MARKED.includes(i) ? 70 : NaN))
const LINE = col((i) => 30 + 5 * Math.sin(i / 7))

const line = (extra = {}) => ({ key: 'ln', label: 'Line', style: 'line', color: '#2962FF', width: 1, legend: { decimals: 2 }, ...extra })
const mark = (marker = {}) => ({ key: 'mk', label: 'Mark', style: 'markers', color: '#ef5350', width: 1, legend: { decimals: 2 },
  marker: { shape: 'arrowDown', position: 'aboveBar', ...marker } })
const atRow = { key: 'mk__at', label: 'Mark price', style: 'line', hidden: true }
const def = (...plots) => ({ id: 'own_marks', schemaVersion: 1, version: 1, label: 'Own marks', inputs: [],
  compute: { kind: 'script', source: 'x' }, plots })
const INST = { instanceId: 'inst:own_marks:1', defId: 'own_marks', inputs: {} }

/** The binder on a real chart: the candles in pane `price`, the indicator in the other of the two panes. */
function draw(d, columns, { price = 0, inPrice = false, markKey = 'mk' } = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = LWC.createChart(el, { width: 800, height: 400 })
  if (price === 1) { const hold = chart.addSeries(LWC.LineSeries, {}, 0); hold.setData(CANDLES.map((c) => ({ time: c.time }))) }
  const candles = chart.addSeries(LWC.CandlestickSeries, {}, price)
  candles.setData(CANDLES)
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: N - 1 })
  const layers = []
  const own = price === 1 ? 0 : 1
  const now = { columns, bars: BARS, plan: { fresh: true }, pane: inPrice ? price : own }
  const registry = {
    getDefinition: (id) => (id === d.id ? d : null), computeFor: () => now.columns, hasAnyFinite: () => true,
    columnKeys: (x) => x.plots.map((p) => p.key),
  }
  const binder = createBinder({ chart, LWC })
  const sync = (next = {}) => binder.sync({
    ...(Object.assign(now, next), {}),
    enabled: true, instances: [INST], registry, bars: now.bars, adjustTime: (t) => t, plan: now.plan,
    // the chart's own rule (`StockChart._applyData`): nothing on a noop, the newest point alone on a live tick unless it is
    // blank, else every point
    applyData: (series, data) => {
      if (now.plan.noop) return
      const last = data[data.length - 1]
      if (now.plan.incr && last && Number.isFinite(last.value)) series.update({ ...last })
      else series.setData(data)
    },
    paneLayout: { priceIndex: price },
    resolvePlacement: () => ({ paneIndex: now.pane, scaleId: 'right', scaleOptions: {}, autoscale: 'default', lastValue: true }),
    priceSeries: () => candles,
    createSeriesMarkers: (series, markers) => { layers.push({ series, markers }); return LWC.createSeriesMarkers(series, markers) },
  })
  sync()
  const held = binder.bindings().find((b) => b.plotKey === markKey)
  const rangeNow = () => held.series.priceScale().getVisibleRange()
  const range = rangeNow()
  /** The prices the marker's series holds, by bar. */
  const prices = () => Object.fromEntries(held.series.data().filter((x) => Number.isFinite(x.value)).map((x) => [(x.time - T(0)) / 86_400, x.value]))
  /** The legend's number for the marker with the crosshair on bar `i`. */
  const chip = (i) => {
    const b = binder.bindings().find((x) => x.plotKey === 'mk')
    const row = b.series.data().find((x) => x.time === T(i))
    const m = new Map([[candles, { time: T(i), close: 1 }], ...(row && Number.isFinite(row.value) ? [[b.series, row]] : [])])
    return engineChips(binder.bindings(), m, registry, [INST]).filter((c) => c.plotKey === 'mk').map((c) => c.value)
  }
  return { rangeNow, prices, chip, chart, candles, layers, range, held, binder, registry, sync, own,
    lineSeries: (binder.bindings().find((b) => b.plotKey === 'ln') || {}).series }
}

describe('A. the indicator\'s pane stands above the price pane', () => {
  it('a marker rides its own pane\'s line, not the candles', () => {
    const got = draw(def(line(), mark()), { ln: LINE, mk: FLAG }, { price: 1 })
    expect(got.layers).toHaveLength(1)
    expect(got.layers[0].series.getPane().paneIndex()).toBe(got.own)
    expect(got.layers[0].series === got.lineSeries).toBe(true)
  })
  it('a Pine script\'s marker too', () => {
    const r = memberPaneDefinition({ id: 'u_pine_above', name: 'x',
      source: ['//@version=5', 'indicator("x")', 'plot(close / 1000, "r")', 'plotshape(close > open, "f", shape.arrowdown, location.abovebar)', ''].join('\n') })
    expect(r.ok, r.reason).toBe(true)
    const keys = { ln: r.definition.plots.find((p) => p.style === 'line').key, mk: r.definition.plots.find((p) => p.style === 'markers').key }
    const pine = { ...r.definition, id: 'own_marks', plots: r.definition.plots }
    const got = draw(pine, { [keys.ln]: LINE, [keys.mk]: FLAG }, { price: 1, markKey: keys.mk })
    expect(got.held.series.getPane().paneIndex()).toBe(0)
    // (a script's own marks are its glyph layer's, engine 152)
    expect(got.held.markerLayer.host.getPane().paneIndex()).toBe(0)
    expect(got.held.markerLayer.glyphMarks.length).toBeGreaterThan(0)
  })
  it('CONTROL: under the price pane it rode that line already', () => {
    const got = draw(def(line(), mark()), { ln: LINE, mk: FLAG })
    expect(got.layers[0].series === got.lineSeries).toBe(true)
  })
  it('as data: the price pane is the one the layout names, in both functions', () => {
    const b = [{ key: 'l', instanceId: 'a', poolKey: 'line', plot: line() }, { key: 'm', instanceId: 'a', poolKey: 'line', plot: mark() }]
    const at = (paneIndex) => [{ paneIndex, scaleId: 'right' }, { paneIndex, scaleId: 'right' }]
    expect(eventGlyphHosts(b, at(0), { priceIndex: 1 })).toEqual([null, 0])
    expect(eventGlyphHosts(b, at(1), { priceIndex: 1 })).toEqual([null, 'price'])
    const cols = new Map([['l', [NaN, 5]]])
    expect(glyphStandColumn(b, at(0), 1, cols, 2, 'aboveBar', 1)).toEqual([null, 5])
    expect(glyphStandColumn(b, at(1), 1, cols, 2, 'aboveBar', 1)).toBeNull()
  })
})

describe('B. a marker at a value, in a pane of its own', () => {
  const at = { position: 'inBar', at: 'mk__at' }
  it.each([['the default position', { at: 'mk__at' }], ['on the bar', at]])('alone in the pane: the pane holds the price it marks, not its yes/no (%s)', (_n, m) => {
    const got = draw(def(mark(m), atRow), { mk: FLAG, mk__at: AT70 })
    expect(got.layers).toHaveLength(1)
    expect(got.layers[0].markers.map((x) => x.price)).toEqual([70, 70, 70])
    expect(got.range.from).toBeGreaterThan(1)
    expect(got.range.from).toBeLessThanOrEqual(70)
    expect(got.range.to).toBeGreaterThanOrEqual(70)
  })
  it('marks that come in stretches, blank between: one series of prices, never split into runs of ones', () => {
    const inRun = (i) => [20, 21, 22, 60, 61, 62].includes(i)
    const got = draw(def(mark({ at: 'mk__at' }), atRow), { mk: col((i) => (inRun(i) ? 1 : NaN)), mk__at: col((i) => (inRun(i) ? 70 : NaN)) })
    expect(got.range.from).toBeGreaterThan(1)
    expect(got.held.runSeries).toHaveLength(0)
  })
  it('beside a line that never reaches it: the pane holds both', () => {
    const got = draw(def(line(), mark({ at: 'mk__at' }), atRow), { ln: LINE, mk: FLAG, mk__at: AT70 })
    expect(got.range.to).toBeGreaterThanOrEqual(70)
    expect(got.range.from).toBeLessThanOrEqual(26)
    expect(got.range.from).toBeGreaterThan(1)
  })
  it('CONTROL: a marker with no price of its own leaves the line\'s range alone', () => {
    const got = draw(def(line(), mark()), { ln: LINE, mk: FLAG })
    expect(got.range.to).toBeLessThan(45)
    expect(got.range.from).toBeGreaterThan(15)
  })
  it('its number in the legend is the one it was (1 where it marks, 0 where it does not), and its price is no axis tag', () => {
    const d = def(mark({ at: 'mk__at' }), atRow)
    const got = draw(d, { mk: FLAG, mk__at: AT70 })
    expect(got.chip(60)).toEqual([1])
    expect(got.chip(61)).toEqual([0])
    expect(got.held.series.options().lastValueVisible).toBe(false)
  })
  it.each([['0 on the other bars', FLAG], ['blank on the other bars, as a script writes it', col((i) => (MARKED.includes(i) ? 1 : NaN))],
    ['blank, the newest bar marked', col((i) => (i === N - 1 || MARKED.includes(i) ? 1 : NaN))],
    ['blank, and marked in stretches', col((i) => ([20, 21, 22, 60, 61, 62].includes(i) ? 1 : NaN))]])('the legend reads what it read, on every bar (%s)', (_n, column) => {
    // the same marker with no price of its own takes the path every marker took
    const was = draw(def(mark()), { mk: column })
    const is = draw(def(mark({ at: 'mk__at' }), atRow), { mk: column, mk__at: col((i) => (column[i] === 1 ? 70 : NaN)) })
    for (const i of [0, 19, 20, 21, 23, 60, 61, 63, 100, N - 1]) expect([i, is.chip(i)]).toEqual([i, was.chip(i)])
  })
  it('a live bar: the mark fires, moves and clears on the forming bar, and the pane follows it', () => {
    const last = N - 1
    const d = def(mark({ at: 'mk__at' }), atRow)
    const cols = (price) => ({ mk: col((i) => (MARKED.includes(i) || (i === last && price !== null) ? 1 : NaN)),
      mk__at: col((i) => (i === last && price !== null ? price : MARKED.includes(i) ? 70 : NaN)) })
    const tick = (c) => [...BARS.slice(0, last), { ...BARS[last], c }]
    const first = cols(null)
    const kept = { mk: Array.from(first.mk), mk__at: Array.from(first.mk__at) }
    const got = draw(d, first)
    const settled = { 20: 70, 60: 70, 100: 70 }
    expect(got.prices()).toEqual(settled)
    for (const [k, price] of [90, 95, null, 40].entries()) {
      got.sync({ columns: cols(price), bars: tick(300 + k), plan: { incr: true } })
      expect(got.prices()).toEqual(price === null ? settled : { ...settled, [last]: price })
      const r = got.rangeNow()
      expect(r.to).toBeGreaterThanOrEqual(Math.max(70, price || 0))
      expect(r.from).toBeLessThanOrEqual(Math.min(70, price || 70))
      expect(r.to).toBeLessThan(price === null ? 71 : 100)
    }
    // the arrays the rows are kept by were never written to
    expect({ mk: Array.from(first.mk), mk__at: Array.from(first.mk__at) }).toEqual(kept)
  })
  it('drawn some bars to the side, and only the newest marks: each on its bar with its own price', () => {
    const mk = col((i) => (MARKED.includes(i) ? 1 : NaN))
    const at = col((i) => (MARKED.includes(i) ? 50 + i : NaN))
    const run = (extra) => {
      const got = draw(def({ ...mark({ at: 'mk__at' }), ...extra }, atRow), { mk, mk__at: at })
      // the glyphs and the series under them name the same bars and prices
      expect(Object.fromEntries(got.layers[0].markers.map((m) => [(m.time - T(0)) / 86_400, m.price]))).toEqual(got.prices())
      return got.prices()
    }
    expect(run({})).toEqual({ 20: 70, 60: 110, 100: 150 })
    expect(run({ displace: -5 })).toEqual({ 15: 70, 55: 110, 95: 150 })
    expect(run({ displaceInput: { key: 'none', add: 4 } })).toEqual({ 24: 70, 64: 110, 104: 150 })
    expect(run({ showLast: 70 })).toEqual({ 60: 110, 100: 150 })
    expect(run({ displace: -5, showLast: 70 })).toEqual({ 55: 110, 95: 150 })
  })
  it('moved from the price pane to its own on a chart where nothing else changed: it holds its prices at once, and back', () => {
    const got = draw(def(mark({ at: 'mk__at' }), atRow), { mk: FLAG, mk__at: AT70 }, { inPrice: true })
    expect(got.prices()[60]).toBe(1)
    got.sync({ pane: 1, plan: { noop: true } })
    expect(got.prices()).toEqual({ 20: 70, 60: 70, 100: 70 })
    got.sync({ pane: 0 })
    expect(got.prices()[60]).toBe(1)
  })
  it('on the price pane it still rides the candles', () => {
    const b = [{ key: 'm', instanceId: 'a', poolKey: 'line', plot: mark({ at: 'mk__at' }) }]
    expect(eventGlyphHosts(b, [{ paneIndex: 0, scaleId: 'right' }])).toEqual(['price'])
  })
})

describe('C. a value read only in the legend is no line to stand on', () => {
  const reading = line({ readingOnly: true })
  it('beside a drawn line: the marker rides the drawn one', () => {
    const b = [{ key: 'r', instanceId: 'a', poolKey: 'line', plot: line({ key: 'r', readingOnly: true }) },
      { key: 'l', instanceId: 'a', poolKey: 'line', plot: line() }, { key: 'm', instanceId: 'a', poolKey: 'line', plot: mark() }]
    const s = b.map(() => ({ paneIndex: 1, scaleId: 'right' }))
    expect(eventGlyphHosts(b, s)).toEqual([null, null, 1])
    expect(glyphStandColumn(b, s, 2, new Map([['r', [900, 900]], ['l', [NaN, 5]]]), 2, 'aboveBar')).toEqual([null, 5])
  })
  it('alone with it: the pane is framed and the marks stand in it', () => {
    const got = draw(def(reading, mark()), { ln: col(() => 900), mk: FLAG })
    // what the glyph stands on, on a marked bar, is in the pane (it was the undrawn 900)
    const on = got.layers[0].series.data().find((p) => p.time === T(60)).value
    expect(on).toBe(1)
    expect(got.range.from).toBeLessThanOrEqual(on)
    expect(got.range.to).toBeGreaterThanOrEqual(on)
  })
})
