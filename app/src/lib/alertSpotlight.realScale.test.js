// Lane Y4 (2026-12-20): an alert level off the visible price range is fitted into view, measured on the REAL
// lightweight-charts price scale (a double cannot say where a price lands: that is the library's arithmetic).
// StockChart installs `(orig) => includeLevelInAutoscale(orig(), spotLevelRef.current)` as the candle series'
// provider (`candleAutoscaleProvider`); this drives the same provider on a real chart, in every scale mode.
import { describe, it, expect, beforeAll } from 'vitest'
import { createChart, CandlestickSeries } from 'lightweight-charts'
import { includeLevelInAutoscale, spotlightOffScreen } from './alertSpotlight'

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

const T = (i) => 1_700_000_000 + i * 86_400
// Twenty bars trading ~200-222: a level at 150 (a stop far below) or 300 (a breakout far above) is off-screen.
const CANDLES = Array.from({ length: 20 }, (_, i) => ({ time: T(i), open: 200 + i, high: 202 + i, low: 199 + i, close: 201 + i }))

function chartWith(level, mode = 0) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createChart(el, { width: 800, height: 400 })
  const ref = { current: level }
  const s = chart.addSeries(CandlestickSeries, {
    autoscaleInfoProvider: (orig) => includeLevelInAutoscale(orig ? orig() : null, ref.current),
  })
  s.priceScale().applyOptions({ mode, autoScale: true })
  s.setData(CANDLES)
  return { chart, s, ref }
}

describe('the spotlight level on a real price scale', () => {
  for (const [name, mode] of [['normal', 0], ['log', 1], ['percent', 2]]) {
    it(`${name}: a level below the visible range is brought into the pane`, () => {
      const control = chartWith(null, mode)
      expect(spotlightOffScreen(control.s, 150), 'CONTROL: without the provider the level is off-screen').toBe(true)
      const { s } = chartWith(150, mode)
      expect(spotlightOffScreen(s, 150)).toBe(false)
      // the candles are still in view too
      expect(spotlightOffScreen(s, 215)).toBe(false)
    })
  }

  it('a level above the range is brought in; the spotlight ending gives the default fit back', () => {
    const { s, ref } = chartWith(300)
    expect(spotlightOffScreen(s, 300)).toBe(false)
    ref.current = null
    s.priceScale().applyOptions({ autoScale: true })
    s.setData(CANDLES)
    expect(spotlightOffScreen(s, 300)).toBe(true)
  })
})
