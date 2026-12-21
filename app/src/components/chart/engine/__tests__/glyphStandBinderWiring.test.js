// (2026-12-20, set n capability-N041) the binder hands a glyph riding a sibling its stand column (`glyphStandColumn`), so
// a marked bar the host histogram leaves blank still draws the glyph; a glyph on the price pane gets none (its candle).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import * as LWC from 'lightweight-charts'

const seen = []
vi.mock('../markerPrimitive', async (orig) => {
  const m = await orig()
  return { ...m, markersFor: (args) => { seen.push(args); return m.markersFor(args) } }
})
const { createBinder } = await import('../binder')
const { definitionFromScript } = await import('../../builder/authoring/jsScriptAnswer')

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
const BARS = Array.from({ length: N }, (_, i) => ({ t: T(i), o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1 }))
const CANDLES = BARS.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }))
function realPane(def, columns) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = LWC.createChart(el, { width: 800, height: 400 })
  const candles = chart.addSeries(LWC.CandlestickSeries, {})
  candles.setData(CANDLES)
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: N - 1 })
  const layers = []
  const binder = createBinder({ chart, LWC })
  binder.sync({
    enabled: true,
    instances: [{ instanceId: `inst:${def.id}:1`, defId: def.id, inputs: {} }],
    registry: {
      getDefinition: (id) => (id === def.id ? def : null),
      computeFor: () => columns,
      hasAnyFinite: () => true,
      columnKeys: (d) => (d.plots || []).map((p) => p.key),
    },
    bars: BARS,
    adjustTime: (t) => t,
    plan: { fresh: true },
    applyData: (series, data) => series.setData(data),
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: {}, autoscale: 'default' }),
    priceSeries: () => candles,
    createSeriesMarkers: (series, markers) => {
      layers.push({ series })
      return LWC.createSeriesMarkers(series, markers)
    },
  })
  const pane = chart.panes()[1]
  const inPane = pane.getSeries()
  const range = inPane[0].priceScale().getVisibleRange()
  return { range, layers, inPane, candles, chart }
}


const META = { name: 'Big moves', pane: 'own', outputs: {
  move: { type: 'histogram', label: 'Big move %' },
  heavy: { type: 'marker', label: 'Heavy volume', position: 'above', shape: 'diamond', color: '#facc15' } } }
const MOVE = Float64Array.from({ length: N }, (_, i) => (i % 10 === 0 ? 4 + (i % 3) : NaN))
const HEAVY = Float64Array.from({ length: N }, (_, i) => (i % 4 === 0 ? 1 : NaN))

describe('the binder hands a pane glyph its stand where the host is blank', () => {
  it('a histogram host: its value, else its base', () => {
    seen.length = 0
    const def = definitionFromScript({ source: 'x' }, META, { id: 'u_n041' })
    realPane(def, { move: MOVE, heavy: HEAVY })
    const call = seen.find((a) => a.marker && a.marker.shape === 'diamond')
    expect(call && call.standColumn).toBeTruthy()
    expect(call.standColumn[10]).toBe(MOVE[10])
    expect(call.standColumn[4]).toBe(0)
  })
})
