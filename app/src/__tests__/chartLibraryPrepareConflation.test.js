// (and, below, "a logical range can be applied in the call as well as queued": setVisibleLogicalRangeNow)
// A RANGE PRESS'S DRAW, PREPARED (scripts/chartLibraryPatch.mjs, "a series can prepare its draw at a coming bar spacing"
// A, B and C; StockChart's range preparation, chart/prepareFrame.js). On the real production build of lightweight-charts,
// patched, with conflation on as the app ships it (chart/conflationSwitch.js) and canvas calls recorded canvas by canvas
// (the same rig as chartLibraryPaint.behaviour.test.js), a chart that prepared the press's bar spacing and a chart that
// did not go through the same steps. After every step:
//   * the two draw the same picture, canvas for canvas, call for call;
//   * a prepared draw TAKES the prepared items (the pane view's items are the very array the preparation built: no
//     rebuild in the press's frame), and the merged rows were built in the preparation, not in the draw;
//   * whatever changed the series between the preparation and the press (new rows, a live update, new options) drops the
//     prepared level: the draw rebuilds it from the series as it is, and still draws what the unprepared chart draws.
//   * frameBarSpacing (chart/prepareFrame.js) is the bar spacing the library sets for a logical range.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PATCHES, patchLightweightCharts } from '../../scripts/chartLibraryPatch.mjs'
import { frameBarSpacing, prepareFrameConflation } from '../components/chart/prepareFrame'
import { createWindowedChart, renderWindowRows, RENDER_WINDOW_OFF_KEY } from '../components/chart/windowedChart'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SHIPPED = readFileSync(path.join(APP, 'node_modules', 'lightweight-charts', 'dist', 'lightweight-charts.production.mjs'), 'utf8')
const LOOKS = PATCHES.filter((p) => p.looks).map((p) => p.name)

let L = null
let SHIPPED_L = null
let log = null
const queue = []
let nextId = 0

beforeAll(async () => {
  const round = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : (typeof v === 'string' ? v : typeof v))
  const ids = new WeakMap()
  const contextFor = (id, el) => new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 600 }
      if (k === 'measureText') return (text) => ({ width: 7 * String(text).length, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      return (...a) => {
        if (!log) return
        const whole = (k === 'clearRect' || k === 'fillRect') && a[0] <= 0 && a[1] <= 0 && a[0] + a[2] >= el.width && a[1] + a[3] >= el.height
        log.push([id, [k, ...a.map(round)].join(' ') + (whole ? ' @whole' : '')])
      }
    },
    set: (_t, k, v) => { if (log) log.push([id, `${String(k)}=${round(v)}`]); return true },
  })
  HTMLCanvasElement.prototype.getContext = function getContext() {
    if (!ids.has(this)) ids.set(this, contextFor(nextId++, this))
    return ids.get(this)
  }
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 600 }, configurable: true })
  let base = 0
  window.requestAnimationFrame = (cb) => { queue.push(cb); return base + queue.length }
  window.cancelAnimationFrame = (id) => { const k = id - base - 1; if (k >= 0 && k < queue.length) queue[k] = null }
  frames.reset = () => { base += queue.length }
  const canvas = await import('fancy-canvas')
  const IMPORT = /import\{([^}]*)\}from"fancy-canvas";/
  const EXPORT = /export\{([^}]*)\};?\s*$/
  const load = (code) => {
    const imported = IMPORT.exec(code)
    const exported = EXPORT.exec(code)
    const takes = imported[1].split(',').map((x) => x.trim().split(' as ')).map(([from, to]) => `${from}:${to || from}`).join(',')
    const gives = exported[1].split(',').map((x) => x.trim().split(' as ')).map(([local, name]) => `${name || local}:${local}`).join(',')
    const body = code.replace(IMPORT, () => `const{${takes}}=uctCanvas;`).replace(EXPORT, () => `return{${gives}}`)
    return new Function('uctCanvas', `"use strict";${body}`)(canvas)
  }
  L = load(patchLightweightCharts(SHIPPED, LOOKS))
  SHIPPED_L = load(SHIPPED)
})

/** Run the library's animation frames until none is asked for: what each canvas shows at the end. */
function frames() {
  const shown = new Map()
  for (let k = 0; k < 6 && queue.length; k++) {
    frames.reset()
    const now = queue.splice(0)
    log = []
    for (const cb of now) if (cb) cb(1000)
    const by = new Map()
    for (const [id, call] of log) { if (!by.has(id)) by.set(id, []); by.get(id).push(call) }
    log = null
    for (const [id, calls] of by) shown.set(id, calls)
  }
  return shown
}
/** A picture with each chart's canvases numbered from its first. */
const picture = (shown, first) => [...shown.entries()].map(([id, calls]) => [id - first, calls]).sort((a, b) => a[0] - b[0])

const N = 8000
const t0 = 1_700_000_000
const rows = (n, shift = 0) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 10 * Math.sin((i + shift) / 37) + 4 * Math.cos((i + shift) / 5.3)
  return { time: t0 + i * 300, open: c - 0.4, high: c + 0.9, low: c - 1.1, close: c + 0.3 }
})

/** A chart as the app draws a zoomed-out intraday one: candles, two averages, the volume histogram (coloured per bar). */
function rig(lib = L) {
  const first = nextId
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = lib.createChart(el, { width: 900, height: 600, timeScale: { enableConflation: true, conflationThresholdFactor: 1, minBarSpacing: 0.1 } })
  const candles = chart.addSeries(lib.CandlestickSeries, {})
  const ma1 = chart.addSeries(lib.LineSeries, { color: '#ff9800', lineWidth: 1 })
  const ma2 = chart.addSeries(lib.LineSeries, { color: '#2196f3', lineWidth: 1 })
  const vol = chart.addSeries(lib.HistogramSeries, { priceScaleId: 'vol' }, 1)
  const all = [candles, ma1, ma2, vol]
  const load = (data) => {
    candles.setData(data)
    ma1.setData(data.map((r, i) => ({ time: r.time, value: r.close + Math.sin(i / 90) })))
    ma2.setData(data.map((r, i) => ({ time: r.time, value: r.close - Math.cos(i / 140) })))
    vol.setData(data.map((r, i) => ({ time: r.time, value: 1000 + (i % 23) * 40, color: r.close >= r.open ? '#26a69a' : '#ef5350' })))
  }
  const view = (from, to) => chart.timeScale().setVisibleLogicalRange({ from, to })
  const prepare = (from, to) => prepareFrameConflation(chart, from, to)
  const draw = () => picture(frames(), first)
  return { first, chart, all, load, view, prepare, draw, candles, ma1, vol }
}
/** One run of the frames both charts asked for (they share the animation-frame queue), each chart's picture apart:
 *  the two are the same, and they are a picture (control: a draw that drew nothing would equal another). */
function same(a, b) {
  const shown = frames()
  const of = (lo, hi) => picture(new Map([...shown].filter(([id]) => id >= lo && id < hi)), lo)
  const x = of(a.first, b.first)
  const y = of(b.first, Infinity)
  expect(x.length).toBeGreaterThan(0)
  expect(x).toEqual(y)
}

// a narrow view (factor 1) and the two wide ones a range press frames (6,000 bars: factor 4; 7,800 bars: factor 8)
const NARROW = [N - 300, N + 3]
const WIDE = [N - 6000, N + 3]
const WIDER = [N - 7800, N + 3]
const paneView = (s) => s.ae.Yh

/** Both charts loaded and drawn at the narrow view. */
function pair() {
  const a = rig(); a.load(rows(N)); a.view(...NARROW); a.draw()
  const b = rig(); b.load(rows(N)); b.view(...NARROW); b.draw()
  return { a, b }
}

describe('a prepared range press draws what an unprepared one draws, from what was prepared', () => {
  it('frameBarSpacing is the bar spacing the library sets for a logical range', () => {
    const r = rig(); r.load(rows(N)); r.view(...NARROW); r.draw()
    for (const [from, to] of [WIDE, WIDER, NARROW, [N - 50, N + 3], [N - 20000, N + 3]]) {
      r.view(from, to); r.draw()
      const ts = r.chart.timeScale()
      const o = ts.options()
      expect(frameBarSpacing(ts.width(), from, to, { minBarSpacing: o.minBarSpacing, maxBarSpacing: o.maxBarSpacing })).toBeCloseTo(o.barSpacing, 9)
    }
  })

  it('P1 the press frames the prepared level: the same picture, the prepared items taken, nothing built in the draw', () => {
    const { a, b } = pair()
    expect(a.prepare(...WIDE)).toBe(4)
    const items = a.all.map((s) => [...paneView(s).uctK.values()][0])
    expect(items.every((x) => Array.isArray(x) && x.length > 0)).toBe(true)
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
    a.all.forEach((s, i) => expect(paneView(s).bg, `series ${i}`).toBe(items[i]))
    // control: the unprepared chart built its own (another array, the same picture)
    b.all.forEach((s, i) => expect(paneView(s).bg).not.toBe(items[i]))
  })

  it('P2 back to the level it left: the kept items are taken again, the same picture', () => {
    const { a, b } = pair()
    a.prepare(...WIDE)
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
    const narrowItems = a.all.map((s) => paneView(s).uctK.get(1))
    expect(narrowItems.every((x) => Array.isArray(x))).toBe(true)
    a.view(...NARROW); b.view(...NARROW)
    same(a, b)
    a.all.forEach((s, i) => expect(paneView(s).bg).toBe(narrowItems[i]))
  })

  it('P3 new rows between the preparation and the press: the level is dropped and rebuilt from the new rows', () => {
    const { a, b } = pair()
    a.prepare(...WIDE)
    const items = paneView(a.candles).uctK.get(4)
    a.load(rows(N, 50)); b.load(rows(N, 50))
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
    expect(paneView(a.candles).bg).not.toBe(items)
  })

  it('P4 a live update between the preparation and the press: the same picture as the unprepared chart', () => {
    const { a, b } = pair()
    a.prepare(...WIDE)
    const last = rows(N)[N - 1]
    const tick = { ...last, close: last.close + 7, high: last.high + 7 }
    a.candles.update(tick); b.candles.update(tick)
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
  })

  it('P5 new options between the preparation and the press (drawn at the level it was): no prepared colour survives', () => {
    const { a, b } = pair()
    a.prepare(...WIDE)
    for (const r of [a, b]) { r.candles.applyOptions({ upColor: '#123456', downColor: '#654321', wickUpColor: '#111111' }); r.vol.applyOptions({ color: '#abcdef' }) }
    // drawn first at the level it is at (the options taken there), then the press
    same(a, b)
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
  })

  it('P6 two presses prepared, the second one pressed: the same picture; at most two levels kept', () => {
    const { a, b } = pair()
    a.prepare(...WIDE)
    a.prepare(...WIDER)
    for (const s of a.all) expect(paneView(s).uctK.size).toBeLessThanOrEqual(2)
    const items = paneView(a.ma1).uctK.get(8)
    a.view(...WIDER); b.view(...WIDER)
    same(a, b)
    expect(paneView(a.ma1).bg).toBe(items)
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
    for (const s of a.all) expect(paneView(s).uctK.size).toBeLessThanOrEqual(2)
  })

  it('P7 a tick that replaces the last bar, at another level than the press: drawn as a chart loaded with the tick (edit D)', () => {
    const last = rows(N)[N - 1]
    const tick = { ...last, close: last.close + 7, high: last.high + 7 }
    const ticked = [...rows(N).slice(0, -1), tick]   // (the reference re-sets the candles only, as the tick changes only them)
    // without any preparation: the press level merged before (zoomed out and back), a tick, out again
    const a = rig(); a.load(rows(N)); a.view(...NARROW); a.draw(); a.view(...WIDE); a.draw(); a.view(...NARROW); a.draw()
    const ref = rig(); ref.load(rows(N)); ref.candles.setData(ticked); ref.view(...NARROW); ref.draw()
    a.candles.update(tick)
    a.view(...WIDE); ref.view(...WIDE)
    same(a, ref)
    // prepared at rest, a tick at the drawn level 4 (refreshed by the library), the press back to 1 and out to 8
    const b = rig(); b.load(rows(N)); b.view(...WIDE); b.draw(); b.prepare(...WIDER); b.prepare(...NARROW)
    const ref2 = rig(); ref2.load(rows(N)); ref2.candles.setData(ticked); ref2.view(...WIDE); ref2.draw()
    b.candles.update(tick)
    b.view(...WIDER); ref2.view(...WIDER)
    same(b, ref2)
    b.view(...NARROW); ref2.view(...NARROW)
    same(b, ref2)
  })

  it('P8 a series changed since its last draw prepares nothing (its draw rebuilds it), and draws as the unprepared one', () => {
    const kept = (r) => r.all.map((s) => (paneView(s).uctK ? paneView(s).uctK.size : 0))
    const { a, b } = pair()
    a.load(rows(N, 9)); b.load(rows(N, 9))
    a.prepare(...WIDE)
    expect(kept(a)).toEqual([0, 0, 0, 0])
    a.view(...WIDE); b.view(...WIDE)
    same(a, b)
    for (const r of [a, b]) r.ma1.applyOptions({ color: '#00ff00' })
    a.prepare(...NARROW)
    expect(kept(a)[1]).toBe(0)
    a.view(...NARROW); b.view(...NARROW)
    same(a, b)
  })

  it('a bar spacing at no conflation level prepares nothing, and the chart draws as the unprepared one', () => {
    const { a, b } = pair()
    expect(a.prepare(N - 100, N + 3)).toBe(4)   // (4 series asked)
    for (const s of a.all) expect(paneView(s).uctK.size).toBe(0)
    a.view(N - 100, N + 3); b.view(N - 100, N + 3)
    same(a, b)
  })
})

describe('prepareFrameConflation asks every series of every pane, and nothing without the edit', () => {
  const fake = (withEdit) => {
    const asked = []
    const s = (name) => (withEdit ? { prepareConflation: (bs) => { asked.push([name, bs]); return 1 } } : {})
    const chart = {
      timeScale: () => ({ width: () => 1000, options: () => ({ minBarSpacing: 0.1, maxBarSpacing: 0 }) }),
      panes: () => [{ getSeries: () => [s('candles'), s('ma')] }, { getSeries: () => [s('vol')] }],
    }
    return { chart, asked }
  }
  it('every series, the frame bar spacing', () => {
    const { chart, asked } = fake(true)
    expect(prepareFrameConflation(chart, 0, 4999)).toBe(3)
    expect(asked).toEqual([['candles', 0.2], ['ma', 0.2], ['vol', 0.2]])
  })
  it('the shipped library (no edit): nothing asked, no throw', () => {
    const { chart, asked } = fake(false)
    expect(prepareFrameConflation(chart, 0, 4999)).toBe(0)
    expect(asked).toEqual([])
    expect(prepareFrameConflation(null, 0, 10)).toBe(0)
  })
})

describe('a logical range applied in the call (setVisibleLogicalRangeNow) draws what the queued one draws', () => {
  const r2 = (r) => r && [Math.round(r.from * 1000) / 1000, Math.round(r.to * 1000) / 1000]
  const state = (r) => ({ range: r2(r.chart.timeScale().getVisibleLogicalRange()), spacing: r.chart.timeScale().options().barSpacing })
  /** two charts at the narrow view: `a` will use the edit, `b` the library's own call */
  const two = () => {
    const a = rig(); a.load(rows(N)); a.view(...NARROW); a.draw()
    const b = rig(); b.load(rows(N)); b.view(...NARROW); b.draw()
    return { a, b }
  }
  it('N1 the chart reports the new view at once, and its range listeners hear it in the call', () => {
    const { a, b } = two()
    const heard = { a: 0, b: 0 }
    a.chart.timeScale().subscribeVisibleLogicalRangeChange(() => { heard.a++ })
    b.chart.timeScale().subscribeVisibleLogicalRangeChange(() => { heard.b++ })
    a.chart.timeScale().setVisibleLogicalRangeNow({ from: WIDE[0], to: WIDE[1] })
    b.chart.timeScale().setVisibleLogicalRange({ from: WIDE[0], to: WIDE[1] })
    expect(r2(a.chart.timeScale().getVisibleLogicalRange())).toEqual(r2({ from: WIDE[0], to: WIDE[1] }))
    expect(heard.a).toBeGreaterThan(0)
    // CONTROL: the queued call still reports the old view, and nobody has heard of it, until its frame
    expect(r2(b.chart.timeScale().getVisibleLogicalRange())).toEqual(r2({ from: NARROW[0], to: NARROW[1] }))
    expect(heard.b).toBe(0)
    same(a, b)
    expect(state(a)).toEqual(state(b))
    expect(heard.b).toBeGreaterThan(0)
  })
  it('N2 anything asked after it in the same task lands as it does after the queued call', () => {
    const { a, b } = two()
    a.chart.timeScale().setVisibleLogicalRangeNow({ from: WIDE[0], to: WIDE[1] })
    b.chart.timeScale().setVisibleLogicalRange({ from: WIDE[0], to: WIDE[1] })
    for (const r of [a, b]) r.chart.timeScale().setVisibleLogicalRange({ from: N - 900, to: N + 3 })
    same(a, b)
    expect(state(a)).toEqual(state(b))
    a.chart.timeScale().setVisibleLogicalRangeNow({ from: WIDER[0], to: WIDER[1] })
    b.chart.timeScale().setVisibleLogicalRange({ from: WIDER[0], to: WIDER[1] })
    for (const r of [a, b]) { r.chart.resize(820, 560); r.candles.update({ ...rows(N + 1)[N], time: t0 + N * 300 }) }
    same(a, b)
    expect(state(a)).toEqual(state(b))
  })
  it('N3 the render window passes it on, translated, and a library without it has none', () => {
    localStorage.removeItem(RENDER_WINDOW_OFF_KEY)
    const make = (lib) => {
      const el = document.createElement('div')
      document.body.appendChild(el)
      const chart = createWindowedChart(lib.createChart(el, { width: 900, height: 600, timeScale: { minBarSpacing: 0.1 } }))
      const candles = chart.addSeries(lib.CandlestickSeries, {})
      chart.window.setPrimary(candles)
      chart.window.setWindow(renderWindowRows(300, 300), { span: 300, tail: 0 })
      candles.setData(rows(N))
      chart.timeScale().setVisibleLogicalRange({ from: N - 300, to: N + 3 })
      frames()
      return chart
    }
    const c = make(L)
    expect(c.window.windowStart()).toBeGreaterThan(0)
    c.timeScale().setVisibleLogicalRangeNow({ from: N - 6000, to: N + 3 })
    expect(r2(c.timeScale().getVisibleLogicalRange())).toEqual(r2({ from: N - 6000, to: N + 3 }))   // full indices, at once
    expect(c.window.windowStart()).toBeLessThanOrEqual(N - 6000)                                     // extended first
    frames()
    expect(r2(c.timeScale().getVisibleLogicalRange())).toEqual(r2({ from: N - 6000, to: N + 3 }))
    expect(make(SHIPPED_L).timeScale().setVisibleLogicalRangeNow).toBe(undefined)
  })
})
