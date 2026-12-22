// (2026-12-22, read off Deepvue's own charts: 768, 413, 24) A PASTED DEEPVUE INDICATOR'S BOXES, LINES AND LABELS ARE DRAWN
// UNDER THE CANDLES, in that order, each once. Through the sandbox, the real binder, the real object layer and the real
// chart library, by the calls each canvas received, in order.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import * as LWC from 'lightweight-charts'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import * as registry from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { createBinder } from './binder'
import { createObjectLayer } from './objectLayer'
import { drawingMaps } from './objectPriceMap.js'
import { splitPorted } from './portedUnderlay.js'
import { portedGeometry } from './objectCanvas'
import { addInstance } from './instanceControls'
import { mergeChartSettings } from '../chartDefaults'
import { stubCanvasForChartLibrary } from '../../../testing/chartLibraryBuilds'
import './jsLane/install.js'

const DAY = 86400
const barsAt = (t0, top = 300) => Array.from({ length: 30 }, (_, i) => ({ t: t0 + i * DAY, o: top - 10 - 4 * i, h: top - 4 * i, l: top - 60 - 4 * i, c: top - 50 - 4 * i, v: 1000 }))
const BARS = barsAt(1700006400)
const CANDLE = '#ab12cd'
const BODY = '#333333'
let Q
const log = []
beforeAll(async () => {
  Q = await loadSandbox(); await warmScriptLane()
  stubCanvasForChartLibrary()
  // every canvas its own context, its calls in one list with the canvas they went to and the ink they were made with
  HTMLCanvasElement.prototype.getContext = function getContext() {
    const el = this
    if (!el.__ctx) {
      const held = {}
      el.__ctx = new Proxy(held, {
        get: (_t, k) => {
          if (k === 'canvas') return el
          if (k === 'measureText') return (s) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
          if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
          return (...a) => { log.push({ on: el.hasAttribute('data-uct-object-layer') ? 'canvas' : el, k, a, ink: held.fillStyle, pen: held.strokeStyle }) }
        },
        set: (_t, k, v) => { held[k] = v; return true },
      })
    }
    return el.__ctx
  }
})
beforeEach(() => { resetScriptColumns(); log.length = 0 })
const open = []
afterEach(() => { for (const done of open.splice(0)) done() })

const deepvue = (compute, pane = 'price') => `var __dvH = { name: "Under", pane: "${pane}", timeframes: [], symbols: [], reqs: {  } };
globalThis.__dvDef = { name: 'Under', panel: '${pane === 'price' ? 'overlay' : 'separate'}', params: {}, outputs: {},
  compute(bar) { if (bar.isLast) { ${compute} } return {} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
const DOWN = `{ labelStyle: 'label_down', color: '${BODY}' }`
const PORTED = deepvue(`bar.label(10, 260, '658.52', ${DOWN}); bar.line(2, 250, 20, 250, { color: '#00FF00' })`)
const OWN = `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) bar.label('l', 10, 260, '658.52', { style: 'up', color: '${BODY}' })
  if (bar.index === bar.count - 1) bar.line('g', 2, 250, 20, 250, { color: '#00FF00' })
  return { c: bar.close } } })`

/** The indicator on a real chart: `sync(bars)`, `paint()` (one full paint of the chart, then the layer's own), what each drew. */
function board(src, { paneIndex = 0, onState = null, noCandles = false } = {}) {
  const r = runScript(Q, src, { bars: BARS })
  expect(r.error || null).toBeNull()
  const def = registry.installUserDefinitions([definitionFromScript({ source: src }, r.meta, { id: 'u_dvunder01' })]).installed[0]
  const el = document.createElement('div'); document.body.appendChild(el)
  const chart = LWC.createChart(el, { width: 900, height: 500 })
  const box = { candles: chart.addSeries(LWC.CandlestickSeries, { upColor: CANDLE, downColor: CANDLE, wickUpColor: CANDLE, wickDownColor: CANDLE, borderVisible: false }) }
  const attached = []
  const watch = (s) => {
    const [on, off] = [s.attachPrimitive.bind(s), s.detachPrimitive.bind(s)]
    s.attachPrimitive = (p) => { attached.push(p); on(p) }
    s.detachPrimitive = (p) => { attached.splice(attached.indexOf(p), 1); off(p) }
    return s
  }
  watch(box.candles)
  const add = chart.addSeries.bind(chart); chart.addSeries = (...a) => watch(add(...a))
  const binder = createBinder({ chart, LWC })
  let frames = []; let layer = null
  const rectOf = (p) => ({ top: p.paneIndex() * 300, height: p.getHeight() })
  const cs = addInstance(mergeChartSettings({}), def.id, registry)
  const inst = cs.indicatorInstances.find((i) => i.defId === def.id)
  const overflow = vi.fn()
  const sync = (bars = BARS, more = {}) => {
    box.candles.setData(bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })))
    binder.sync({ enabled: true, cs, instances: [{ ...inst, ...more }], registry, bars, tf: 'D', symbol: { ticker: 'AMD', exchange: 'NASDAQ' }, sym: 'AMD',
      newestBarIsForming: false, adjustTime: (t) => t, applyData: (s, d) => s.setData(d), plan: { fresh: true }, priceSeries: () => (noCandles ? null : box.candles),
      resolvePlacement: () => ({ paneIndex, scaleId: 'right', scaleOptions: {} }),
      createObjectLayer: () => { layer = createObjectLayer({ container: el, raf: (cb) => frames.push(cb), cancel: () => { frames = [] }, onLabelOverflow: overflow,
        mapping: () => { const mine = binder.bindings().filter((b) => b.series); const a = binder.drawingAnchorOf(inst.instanceId)
          const m = drawingMaps(mine.length ? mine : a ? [{ instanceId: inst.instanceId, series: a }] : [], box.candles, rectOf)
          return { timeToX: (t) => chart.timeScale().timeToCoordinate(t), priceToY: m.own.toY, band: m.own.band, over: m.over ? { priceToY: m.over.toY, band: m.over.band } : null, width: 900, height: 500, rightInset: chart.priceScale('right').width() } } })
        if (onState) { const set = layer.set; layer.set = (st, ...a) => { if (st) onState(st); return set(st, ...a) } }
        return layer } })
  }
  const paint = () => {
    log.length = 0
    chart.applyOptions({})
    const shot = chart.takeScreenshot()
    for (let i = 0; i < 4 && frames.length; i += 1) { const due = frames; frames = []; due.forEach((f) => f()) }
    return { shot, all: log.slice() }
  }
  open.push(() => { binder.teardown(); chart.remove(); el.remove(); registry.uninstallUserDefinition(def.id) })
  return { sync, paint, chart, box, attached, binder, overflow, layer: () => layer, pending: () => frames.length }
}
const words = (all, w = '658.52') => all.map((c, i) => [c, i]).filter(([c]) => c.k === 'fillText' && c.a[0] === w)
const hung = (attached) => attached.filter((p) => 'attached' in p && p.paneViews()[0]?.zOrder() === 'bottom').length

/** Every stroke of `ink`: the canvas it is on, where in the list, and its first and last point. */
const strokes = (all, ink) => { const out = []; let pts = []
  all.forEach((c, i) => { if (c.k === 'beginPath') pts = []; else if (c.k === 'moveTo' || c.k === 'lineTo') pts.push(c.a); else if (c.k === 'stroke' && c.pen === ink) out.push({ on: c.on, i, from: pts[0], to: pts.at(-1) }) }); return out }
const GREEN = '#00FF00'
const line = (x1, y1, x2, y2, more = '') => `bar.line(${x1}, ${y1}, ${x2}, ${y2}, { color: '${GREEN}'${more} })`

describe("a pasted Deepvue indicator's drawings are under the candles", () => {
  it('⭐ box, line, label, then the candles: one canvas, each once, nothing left over the chart', () => {
    const b = board(deepvue(`bar.label(10, 260, '658.52', ${DOWN}); ${line(2, 250, 20, 250)}; bar.box(4, 270, 16, 230, { fillColor: '#445566', borderWidth: 0 })`)); b.sync()
    const { all } = b.paint()
    const box = all.map((c, i) => [c, i]).filter(([c]) => c.k === 'fillRect' && c.ink === '#445566')
    const lines = strokes(all, GREEN); const said = words(all)
    expect([box.length, lines.length, said.length]).toEqual([1, 1, 1])
    const pane = said[0][0].on
    expect([box[0][0].on === pane, lines[0].on === pane]).toEqual([true, true])
    const candle = all.findIndex((c) => c.on === pane && c.k === 'fillRect' && c.ink === CANDLE)
    const order = [box[0][1], lines[0].i, said[0][1], candle]
    expect(order).toEqual([...order].sort((x, y) => x - y))
    expect(all.filter((c) => c.on === 'canvas' && /^(fill|stroke|fillRect|strokeRect|fillText)$/.test(c.k))).toEqual([])
    expect(b.layer().stats().drawn).toMatchObject({ box: 1, line: 1, label: 1 })
  })
  it('the fill between two of its lines goes with them; its tables, trade markers and polylines stay on the canvas', () => {
    const s = { ported: true, boxes: [1], lines: [2], fills: [3], labels: [4], polylines: [5], tables: [6], tradeMarkers: [7], frame: 'f' }
    expect(splitPorted(s)).toEqual([{ ...s, boxes: [], lines: [], fills: [], labels: [] }, { ...s, polylines: [], tables: [], tradeMarkers: [] }])
    expect(splitPorted({ ...s, ported: undefined })[1]).toBeNull()
  })
  it('a line past the newest bar and one that is extended are drawn whole, and ask for the same room as on the canvas', () => {
    const src = deepvue(`${line(20, 250, 35, 240)}; ${line(5, 200, 10, 200, ", extend: 'right'")}; bar.box(25, 270, 38, 260, { fillColor: '#445566' })`)
    const at = (opts) => { const b = board(src, opts); b.sync(); const { all } = b.paint(); b.paint()
      return { lines: strokes(all, GREEN), room: Math.max(...b.overflow.mock.calls.map(([px]) => px)), plot: b.chart.timeScale().width(), hung: hung(b.attached), stats: b.layer().stats() } }
    const [under, over] = [at(), at({ noCandles: true })]
    expect([under.hung, over.hung]).toEqual([1, 0])
    expect(over.lines.map((l) => l.on)).toEqual(['canvas', 'canvas'])
    expect([under.lines[0].from, under.lines[0].to, under.lines[1].from]).toEqual([over.lines[0].from, over.lines[0].to, over.lines[1].from])
    expect(under.lines[1].to[0]).toBeGreaterThanOrEqual(under.plot)          // to the edge of the plot, level
    expect(under.lines[1].to[1]).toBe(over.lines[1].to[1])
    expect(under.room).toBeGreaterThan(0)
    expect(under.room).toBe(over.room)
    expect(under.stats.drawn).toEqual(over.stats.drawn)
  })
  it('the price scale still makes room for its lines: on the price chart as on the canvas, in a pane of its own from them alone', () => {
    const scale = (opts) => { const b = board(deepvue(line(2, 290, 20, 330)), opts); b.sync(); b.paint(); b.sync(); b.paint(); return b.box.candles.priceScale().getVisibleRange() }
    const bare = (() => { const b = board(deepvue(line(2, 260, 20, 260))); b.sync(); b.paint(); return b.box.candles.priceScale().getVisibleRange() })()
    const got = scale()
    expect(got.to).toBeGreaterThanOrEqual(330)
    expect(bare.to).toBeLessThan(330)
    expect(got).toEqual(scale({ noCandles: true }))
    const b = board(deepvue(`${line(2, 5, 20, 5)}; ${line(2, 500, 20, 500)}`, 'own'), { paneIndex: 1 }); b.sync()
    const ys = strokes(b.paint().all, GREEN).map((l) => l.from[1])
    const height = b.chart.panes()[1].getHeight()
    expect(ys).toHaveLength(2)
    ys.forEach((y) => { expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(height) })
  })
  it('from a lower pane, a line and a box sent to the price chart are under its candles, once, by its scale; the rest stay in their pane', () => {
    const b = board(deepvue(`${line(2, 5, 20, 5)}; ${line(2, 250, 20, 250)}; bar.box(4, 270, 16, 230, { fillColor: '#445566', borderWidth: 0 })`, 'own'),
      { paneIndex: 1, onState: (s) => { s.lines[1].overlay = true; s.boxes[0].overlay = true } }); b.sync()
    const { all } = b.paint()
    const box = all.map((c, i) => [c, i]).filter(([c]) => c.k === 'fillRect' && c.ink === '#445566')
    const lines = strokes(all, GREEN)
    expect([box.length, lines.length]).toEqual([1, 2])
    const price = box[0][0].on
    const candle = all.findIndex((c) => c.on === price && c.k === 'fillRect' && c.ink === CANDLE)
    expect(candle).toBeGreaterThan(box[0][1])
    const [sent] = lines.filter((l) => l.on === price); const [stays] = lines.filter((l) => l.on !== price)
    expect(sent.i).toBeLessThan(candle)
    expect(sent.from[1]).toBeCloseTo(b.box.candles.priceToCoordinate(250), 5)
    expect(stays.on === 'canvas').toBe(false)
    expect(b.layer().stats().drawn).toMatchObject({ line: 2, box: 1 })
  })
  it('⭐ a label is drawn once, before the candles, at its own place under the point', () => {
    const b = board(PORTED); b.sync()
    const { all } = b.paint()
    const said = words(all)
    expect(said).toHaveLength(1)
    const [word, at] = said[0]
    expect(word.on).not.toBe('canvas')
    const candles = all.map((c, i) => [c, i]).filter(([c]) => c.k === 'fillRect' && c.ink === CANDLE && c.on === word.on)
    expect(candles.length).toBeGreaterThan(20)
    expect(at).toBeLessThan(candles[0][1])
    const body = all.find((c) => c.k === 'fillRect' && c.ink === BODY)
    const y = b.box.candles.priceToCoordinate(260)
    expect(body.a[1] - y).toBeCloseTo(portedGeometry(10).pointerV, 5)
    expect(b.layer().stats().drawn).toMatchObject({ label: 1, line: 1 })
  })
  it("CONTROL: the chart's own script draws its label and its line on the canvas over the candles, and hangs nothing", () => {
    const b = board(OWN); b.sync()
    const { all } = b.paint()
    expect(words(all).map(([c]) => c.on)).toEqual(['canvas'])
    expect(strokes(all, GREEN).map((c) => c.on)).toEqual(['canvas'])
    expect(hung(b.attached)).toBe(0)
  })
  it("the chart's own script's box writes in the part of it on screen, its label spacing on or off; a ported one's does not (`boxTextInView.test.js`)", () => {
    const of = (src, more) => { let st; const b = board(src, { onState: (s) => { st = s } }); b.sync(BARS, more); return [st.boxes.length, st.boxTextInView] }
    const own = `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) { if (bar.index === bar.count - 1) bar.box('b', 2, 260, 20, 250, { text: 'Zone' }); return { c: bar.close } } })`
    expect(of(own)).toEqual([1, true])
    expect(of(own, { presentation: { labelSpacing: false } })).toEqual([1, true])
    expect(of(deepvue("bar.box(4, 270, 16, 230, { fillColor: '#445566' })"))).toEqual([1, undefined])
  })
  it('a ported indicator with only lines hangs one; with nothing to draw under the candles, none', () => {
    const b = board(deepvue(line(2, 250, 20, 250))); b.sync(); b.paint()
    expect(hung(b.attached)).toBe(1)
    const t = board(deepvue(line(2, 250, 20, 250)), { onState: (st) => { st.lines = [] } }); t.sync(); t.paint()
    expect(hung(t.attached)).toBe(0)
    const s = { labels: [], lines: [], ported: true, tables: [1] }
    expect(splitPorted(s)[0]).toBe(s)
  })
  it('hidden, deleted or torn down, it is gone; shown again, it is back, once', () => {
    const b = board(PORTED); b.sync(); b.paint()
    expect(hung(b.attached)).toBe(1)
    b.sync(BARS, { hidden: true })
    expect(hung(b.attached)).toBe(0)
    expect(words(b.paint().all)).toHaveLength(0)
    b.sync()
    expect(words(b.paint().all)).toHaveLength(1)
    b.binder.teardown()
    expect(hung(b.attached)).toBe(0)
    expect(words(b.paint().all)).toHaveLength(0)
  })
  it('another symbol or timeframe, on the same candles or on a series made anew: still there, once, at its price', () => {
    const b = board(PORTED); b.sync(); b.paint()
    b.sync(barsAt(1600041600, 320))
    expect(words(b.paint().all)).toHaveLength(1)
    const old = b.box.candles
    b.chart.removeSeries(old)
    b.box.candles = b.chart.addSeries(LWC.CandlestickSeries, { upColor: CANDLE, downColor: CANDLE })
    b.sync()
    const { all } = b.paint()
    expect(words(all)).toHaveLength(1)
    expect(all.find((c) => c.k === 'fillRect' && c.ink === BODY).a[1] - b.box.candles.priceToCoordinate(260)).toBeCloseTo(portedGeometry(10).pointerV, 5)
  })
  it('in a lower pane it hangs there, on that pane\'s scale', () => {
    const b = board(deepvue(`bar.label(10, 5, 'low', ${DOWN}); bar.label(20, 9, 'high', ${DOWN})`, 'own'), { paneIndex: 1 }); b.sync()
    const { all } = b.paint()
    const [low, high] = [words(all, 'low'), words(all, 'high')]
    expect([low.length, high.length]).toEqual([1, 1])
    expect(low[0][0].on).not.toBe('canvas')
    expect(all.some((c) => c.on === low[0][0].on && c.ink === CANDLE)).toBe(false)      // the lower pane's canvas, not the candles'
    expect(low[0][0].a[2]).toBeGreaterThan(high[0][0].a[2])
    expect(b.layer().stats().drawn.label).toBe(2)
  })
  it('from a lower pane, one that asks for the price chart hangs on the candles, the rest on their own pane', () => {
    const layer = createObjectLayer({ container: document.createElement('div'), mapping: () => null, raf: () => 1, cancel: () => {} })
    const label = (id, more) => ({ id, x: 1, y: 1, text: 'T', style: 'label_up', color: BODY, ...more })
    const on = new Set()
    const got = () => [...on].map((u) => [u.series, u.ids, u.ownPane])
    const hang = (series) => { const u = { series, set: (n) => { u.ids = n.state.labels.map((l) => l.id); u.ownPane = n.ownPane }, stats: () => null, release: () => on.delete(u) }; on.add(u); return u }
    layer.set({ lines: [], boxes: [], fills: [], polylines: [], tables: [], ported: true, labels: [label(1), label(2, { overlay: true })] }, 'a')
    layer.hangPorted({ own: 'mine', over: 'candles' }, (t) => t, hang)
    expect(got()).toEqual([['mine', [1], true], ['candles', [2], false]])
    layer.hangPorted({ own: 'candles', over: null }, (t) => t, hang)        // moved onto the price chart
    expect(got()).toEqual([['candles', [1, 2], false]])
    layer.hangPorted(null, (t) => t, hang)                                  // a chart with no candles to hang on
    expect(got()).toEqual([])
  })
  it('a tick that moves no label does not work their places out again; a price scale that moved does', () => {
    const b = board(deepvue(`bar.label(10, 260, 'one', ${DOWN}); bar.label(11, 256, 'two', ${DOWN})`)); b.sync()
    const bodies = () => b.paint().all.filter((c) => c.k === 'fillRect' && c.ink === BODY && c.a[2] > 2).map((c) => c.a[1])
    const off = (ys) => ys.map((y, i) => y - b.box.candles.priceToCoordinate([260, 256][i]) - portedGeometry(10).pointerV)
    b.box.candles.priceScale().setVisibleRange({ from: 100, to: 400 })
    const near = bodies()
    expect(off(near)[0]).toBeLessThan(-1)                                   // they would overlap: set apart
    expect(bodies()).toEqual(near)                                         // painted again, still apart
    b.box.candles.priceScale().setVisibleRange({ from: 240, to: 270 })
    off(bodies()).forEach((d) => expect(d).toBeCloseTo(0, 5))               // zoomed in they stand clear: each at its point
  })
  it('⛔ the chart\'s own paint never writes to the chart: the layer is asked for a frame only when the count moved', () => {
    const b = board(PORTED); b.sync(); b.paint()
    b.overflow.mockClear()
    b.chart.applyOptions({}); b.chart.takeScreenshot()
    expect(b.pending()).toBe(0)
    expect(b.overflow).not.toHaveBeenCalled()
  })
})
