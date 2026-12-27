// ⭐⭐ ENGINE 152 — WHERE A PINE SCRIPT STANDS (`hist-check-504` to `-507`, NYSE:RDDT 1D, TradingView's own canvas calls): all an `overlay = true`
// script draws is behind the candles, its drawings over its own plots; `behind_chart = false` puts all of it in front; from a pane of its own,
// `force_overlay = true` draws in front. Through the member's door, the real binder, object layer and chart library, by the calls in order.
import { translatePine } from '../ast/pine.js'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import * as LWC from 'lightweight-charts'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { createObjectLayer } from '../objectLayer'
import { drawingMaps } from '../objectPriceMap.js'
import { splitPorted } from '../portedUnderlay.js'
import { candleSideOf } from '../pineDrawings.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { stubCanvasForChartLibrary } from '../../../../testing/chartLibraryBuilds'

const DAY = 86400
const BARS = Array.from({ length: 30 }, (_, i) => ({ t: new Date((1700006400 + i * DAY) * 1000).toISOString().slice(0, 10), o: 290 - 4 * i, h: 300 - 4 * i, l: 240 - 4 * i, c: 250 - 4 * i, v: 1000 }))
const CANDLE = '#ab12cd'
const log = []
beforeAll(() => {
  stubCanvasForChartLibrary()
  HTMLCanvasElement.prototype.getContext = function getContext() {
    const el = this
    if (!el.__ctx) {
      const held = {}
      el.__ctx = new Proxy(held, {
        get: (_t, k) => {
          if (k === 'canvas') return el
          if (k === 'font') return held.font || '10px x'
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
beforeEach(() => { log.length = 0; vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1'); vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1') })
const open = []
afterEach(() => { for (const done of open.splice(0)) done(); vi.unstubAllEnvs() })

const LINE = '#00FF00', BOX = '#445566', PLOT = '#FF8800', MARK = '#0000AA'
const DRAWN = `plot(low + 20, "P", color = ${PLOT}, linewidth = 3)
plotshape(bar_index == 12, "M", style = shape.square, location = location.belowbar, color = ${MARK}, size = size.normal)
if barstate.islast
    line.new(2, 250, 20, 250, color = ${LINE})
    box.new(4, 270, 16, 230, bgcolor = ${BOX}, border_width = 0)
    label.new(10, 260, "words")
`
const script = (declared, body = DRAWN) => `//@version=6\nindicator("Hist Check", ${declared})\n${body}`

function board(source, { paneIndex, candlesOnTop = true } = {}) {
  const pane = memberPaneDefinition({ source, id: 'u_behind', name: 'T' })
  expect(pane.ok, pane.reason || '').toBe(true)
  const def = registry.installUserDefinitions([pane.definition]).installed[0]
  const at = paneIndex ?? (def.placement.target === 'price' ? 0 : 1)
  const el = document.createElement('div'); document.body.appendChild(el)
  const chart = LWC.createChart(el, { width: 900, height: 500 })
  const candles = chart.addSeries(LWC.CandlestickSeries, { upColor: CANDLE, downColor: CANDLE, wickUpColor: CANDLE, wickDownColor: CANDLE, borderVisible: false })
  const other = chart.addSeries(LWC.LineSeries, { color: '#123456' })            // another indicator's line, not this script's to move
  const binder = createBinder({ chart, LWC })
  let frames = [], layer = null
  const rectOf = (p) => ({ top: p.paneIndex() * 300, height: p.getHeight() })
  const sync = (more = {}) => {
    candles.setData(BARS.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })))
    other.setData(BARS.map((b) => ({ time: b.t, value: b.c })))
    binder.sync({ enabled: true, instances: [{ instanceId: 'a', defId: def.id, inputs: {}, ...more }], registry, bars: BARS, tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, sym: 'RDDT',
      newestBarIsForming: false, historyFromListing: true, adjustTime: (t) => t, applyData: (s, d) => s.setData(d), plan: { fresh: true }, priceSeries: () => candles, candlesOnTop,
      createSeriesMarkers: LWC.createSeriesMarkers,
      resolvePlacement: (_i, _d, _c, plot) => ({ paneIndex: plot && plot.pane === 'price' ? 0 : at, scaleId: 'right', scaleOptions: {} }),
      createObjectLayer: () => { layer = createObjectLayer({ container: el, raf: (cb) => frames.push(cb), cancel: () => { frames = [] },
        mapping: () => { const m = drawingMaps(binder.bindings().filter((b) => b.series), candles, rectOf)
          return { timeToX: (t) => chart.timeScale().timeToCoordinate(t), priceToY: m.own.toY, band: m.own.band, over: m.over ? { priceToY: m.over.toY, band: m.over.band } : null, width: 900, height: 500, rightInset: 60 } } })
        return layer } })
  }
  const paint = () => {
    log.length = 0
    chart.applyOptions({}); chart.takeScreenshot()
    for (let i = 0; i < 4 && frames.length; i += 1) { const due = frames; frames = []; due.forEach((f) => f()) }
    return log.slice()
  }
  open.push(() => { binder.teardown(); chart.remove(); el.remove(); registry.uninstallUserDefinition(def.id) })
  return { def, sync, paint, chart, candles, other, binder, layer: () => layer }
}
const INK = /^(fill|stroke|fillRect|strokeRect|fillText)$/
/** Where each first appears in the calls, by the canvas it is on. */
const firsts = (all) => {
  const find = (f) => { const i = all.findIndex((c) => INK.test(c.k) && f(c)); return i < 0 ? null : { i, on: all[i].on === 'canvas' ? 'canvas' : 'chart' } }
  return { plot: find((c) => c.pen === PLOT || c.ink === PLOT), mark: find((c) => c.ink === MARK), line: find((c) => c.pen === LINE), box: find((c) => c.ink === BOX),
    words: find((c) => c.k === 'fillText' && c.a[0] === 'words'), candle: find((c) => c.k === 'fillRect' && c.ink === CANDLE) }
}
const orderOf = (f) => Object.entries(f).filter(([, v]) => v).sort((a, b) => (a[1].on === b[1].on ? a[1].i - b[1].i : a[1].on === 'canvas' ? 1 : -1)).map(([k]) => k)

describe('an `overlay = true` script', () => {
  it('⭐⭐ stands behind the candles whole: its plots, marks, lines, boxes and labels, in that order, each once', () => {
    const b = board(script('overlay = true')); b.sync()
    const all = b.paint(), f = firsts(all)
    expect(orderOf(f)).toEqual(['plot', 'mark', 'line', 'box', 'words', 'candle'])
    expect(all.filter((c) => c.on === 'canvas' && INK.test(c.k))).toEqual([])
    expect(b.layer().stats().drawn).toMatchObject({ line: 1, box: 1, label: 1 })
  })
  it('its drawings are placed by the price scale, wherever they hang', () => {
    const b = board(script('overlay = true')); b.sync(); b.paint(); b.sync()
    const all = b.paint()
    const at = all.findIndex((c) => c.k === 'stroke' && c.pen === LINE)
    const from = all.slice(0, at).reverse().find((c) => c.k === 'moveTo').a
    expect(Math.abs(from[1] - b.candles.priceToCoordinate(250))).toBeLessThanOrEqual(1)
  })
  it('⛔ another indicator is not moved, nothing is written a second time, and a line that comes back goes behind again', () => {
    const b = board(script('overlay = true')); b.sync()
    const stands = () => b.chart.panes()[0].getSeries().map((s) => s.seriesOrder())
    const all = b.chart.panes()[0].getSeries(), before = stands()
    const moved = vi.fn()
    for (const s of all) { const set = s.setSeriesOrder.bind(s); s.setSeriesOrder = (n) => { moved(n); set(n) } }
    b.sync()
    expect(moved).not.toHaveBeenCalled()
    expect(stands()).toEqual(before)
    b.candles.setSeriesOrder(0); moved.mockClear()
    b.sync()
    expect(moved.mock.calls.length).toBeGreaterThan(0)
    expect(orderOf(firsts(b.paint())).at(-1)).toBe('candle')
  })
  it('a chart that does not keep its candles on top is left as it is', () => {
    const b = board(script('overlay = true'), { candlesOnTop: false }); b.sync()
    const f = firsts(b.paint())
    expect(f.candle.i).toBeLessThan(f.plot.i)
  })
  it('moved by the member to a pane of its own, the canvas draws it', () => {
    const b = board(script('overlay = true'), { paneIndex: 1 }); b.sync()
    const f = firsts(b.paint())
    expect([f.line.on, f.box.on, f.words.on]).toEqual(['canvas', 'canvas', 'canvas'])
  })
})

describe('`behind_chart = false`', () => {
  it('⭐ puts all of it in front, in the same order', () => {
    const b = board(script('overlay = true, behind_chart = false')); b.sync()
    expect(b.def.placement).toMatchObject({ target: 'price', inFront: true })
    b.candles.setSeriesOrder(99)                      // the chart's own "candles on top" pass…
    b.binder.stackScripts(b.candles)                  // …and what follows it
    expect(orderOf(firsts(b.paint()))).toEqual(['candle', 'plot', 'mark', 'line', 'box', 'words'])
  })
  it('its bands too; an ordinary script\'s stay under the chart', () => {
    const band = 'a = plot(high + 5, "A")\nb = plot(low - 5, "B")\nfill(a, b, color = color.new(#778899, 40))\n'
    const zOf = (declared) => {
      const b = board(script(declared, band)); b.sync()
      return b.binder.bindings().filter((x) => x.fill).map((x) => x.fill.primitive.paneViews()[0].zOrder())
    }
    expect(zOf('overlay = true')).toEqual(['bottom'])
    expect(zOf('overlay = true, behind_chart = false')).toEqual(['normal'])
  })
  it('⛔ says nothing where it is `true`, not written, or the script has a pane of its own', () => {
    for (const d of ['overlay = true', 'overlay = true, behind_chart = true', 'overlay = false, behind_chart = false', 'behind_chart = false']) {
      const pane = memberPaneDefinition({ source: script(d), id: 'u_behind', name: 'T' })
      expect('inFront' in pane.definition.placement, d).toBe(false)
      // …and the translation says nothing of it either (the pane asks it only of a script on the price chart)
      expect('inFront' in translatePine(script(d), {}).presentation, d).toBe(false)
    }
  })
})

describe('from a pane of its own', () => {
  it('⭐ `force_overlay = true` draws on the price chart in front of the candles; the rest stays in its pane', () => {
    const body = `plot(volume, "V")\nplot(low + 20, "P", color = ${PLOT}, linewidth = 3, force_overlay = true)\nif barstate.islast\n    line.new(2, 250, 20, 250, color = ${LINE}, force_overlay = true)\n`
    const b = board(script('overlay = false', body)); b.sync()
    expect(b.def.plots.map((p) => candleSideOf(b.def, p))).toEqual([null, 'front'])
    expect(firsts(b.paint()).line.on).toBe('canvas')
  })
})

describe('the parts', () => {
  it('a Pine script\'s polylines go behind with its lines; its tables and trade markers stay on the canvas', () => {
    const s = { behind: true, boxes: [1], lines: [2], fills: [3], labels: [4], polylines: [5], tables: [6], tradeMarkers: [7], frame: 'f' }
    expect(splitPorted(s)).toEqual([{ ...s, boxes: [], lines: [], fills: [], labels: [], polylines: [] }, { ...s, tables: [], tradeMarkers: [] }])
    expect(splitPorted({ ...s, behind: undefined })[1]).toBeNull()
  })
  it('⛔ only a Pine script has a side', () => {
    const price = { target: 'price' }
    expect(candleSideOf({ compute: { kind: 'runtime' }, placement: price })).toBe('behind')
    expect(candleSideOf({ compute: { kind: 'runtime' }, placement: { target: 'pane' } })).toBe(null)
    for (const compute of [{ kind: 'script' }, { kind: 'ast' }, { kind: 'native' }]) expect(candleSideOf({ compute, placement: price }, {})).toBe(null)
  })
})
