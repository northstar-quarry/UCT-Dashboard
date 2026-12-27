import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// (2026-12-07) A currency pair's chart reads its decimals from its own price.
//
// Measured on the pair chart: PEPEUSD trades at 0.0000036 and every number on its chart read "0.00" (the price
// scale, the O/H/L/C legend, the averages), because a chart's default is cents. A pair (`roundTheClock`) now takes
// its decimals from its newest candle (`lib/priceDecimals`): cents from ten dollars up, four decimals from one to
// ten, four significant digits under a dollar. A stock is untouched. These cases read the format the AXIS uses
// (the first series on the main pane's right scale), as StockChart.priceFormatLate.test.jsx does.

let seriesLog
vi.mock('lightweight-charts', () => {
  const makeSeries = (kind, opts, paneIndex) => {
    const o = { ...(opts || {}) }
    const s = {
      kind, paneIndex: paneIndex || 0, removed: false,
      setData: (d) => { s.rows = d; s.valued ||= d.some((r) => 'value' in r) }, update: () => {},
      applyOptions: (x) => { Object.assign(o, x || {}) },
      options: () => o,
      getPane: () => ({ getSeries: () => seriesLog.filter(t => !t.removed && t.paneIndex === s.paneIndex) }),
      priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({}), removePriceLine: () => {},
      setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0,
      priceFormatter: () => ({ format: (v) => String(v) }), data: () => [],
    }
    seriesLog.push(s)
    return s
  }
  const chart = {
    addSeries: (type, opts, paneIndex) => makeSeries(type?.__kind || 'other', opts, paneIndex),
    removeSeries: (s) => { if (s) s.removed = true }, applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: { __kind: 'candle' }, HistogramSeries: { __kind: 'hist' }, LineSeries: { __kind: 'line' },
    AreaSeries: { __kind: 'area' }, BarSeries: { __kind: 'bar' }, BaselineSeries: { __kind: 'baseline' },
    createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const { default: StockChart } = await import('./StockChart')

const mk = (price) => Array.from({ length: 260 }, (_, i) => {
  const t = new Date(Date.UTC(2025, 9, 1) + i * 86400000).toISOString().slice(0, 10)
  const c = price * (1 + Math.sin(i / 9) * 0.05)
  return { t, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 }
})
const PEPE = mk(0.0000036)
const XRP = mk(2.14)
const BTC = mk(47000)
const CANDLES = { chartType: 'candles' }
const WHOLE = Object.freeze({ type: 'custom', formatter: (v) => Math.round(v).toLocaleString('en-US'), minMove: 1 })

const onMain = () => seriesLog.filter(s => !s.removed && s.paneIndex === 0 && (s.options().priceScaleId ?? 'right') === 'right')
const axisFormat = () => onMain()[0]?.options().priceFormat ?? null
const drawn = () => vi.waitFor(() => expect(onMain().length).toBeGreaterThan(0), { timeout: 4000 })
const settle = () => new Promise((r) => setTimeout(r, 60))

beforeEach(() => {
  cleanup()
  seriesLog = []
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})

describe("a pair's price scale has the decimals its price needs", () => {
  it('a coin worth a fraction of a cent: four significant digits, on the axis the member reads', async () => {
    render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(9), { timeout: 4000 })
    expect(axisFormat()).toEqual({ type: 'price', precision: 9, minMove: 1e-9 })
    for (const s of onMain()) expect(s.options().priceFormat?.precision, s.kind).toBe(9)      // every series on the scale
  })

  it('a coin between one and ten dollars: four decimals', async () => {
    render(<StockChart sym="XRPUSD" tf="D" barsOverride={XRP} settingsOverride={CANDLES} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(4), { timeout: 4000 })
  })

  it('a coin over ten dollars keeps the plain default (cents): no format is set at all', async () => {
    render(<StockChart sym="BTCUSD" tf="D" barsOverride={BTC} settingsOverride={CANDLES} roundTheClock />)
    await drawn()
    await settle()
    expect(axisFormat()).toBe(null)
  })

  // (2026-12-22) the Terminal's PEPEUSD chart read 0.00 again: its host had stopped passing the prop
  it('a host that says nothing about the coin: its symbol is enough', async () => {
    render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(9), { timeout: 4000 })
  })

  it("CONTROL: a study item that happens to read like a coin is an item, not a coin", async () => {
    render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} studyMode />)
    await drawn()
    await settle()
    expect(axisFormat()).toBe(null)
  })

  it("CONTROL: a stock at the same tiny price is untouched (the rule is a pair's)", async () => {
    render(<StockChart sym="PENNY" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} />)
    await drawn()
    await settle()
    expect(axisFormat()).toBe(null)
  })

  it('a new symbol in the same chart takes its own decimals', async () => {
    const { rerender } = render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(9), { timeout: 4000 })
    rerender(<StockChart sym="XRPUSD" tf="D" barsOverride={XRP} settingsOverride={CANDLES} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(4), { timeout: 4000 })
  })
})

// (2026-12-27, seen on /charts) CoinGecko has no volume per candle: the pane drew a line of zeros and "Volume 0"
describe('a coin whose candles carry no volume', () => {
  const listedAs = (source) => vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({ ok: true, json: () => Promise.resolve(
    String(url).includes('/api/crypto/pairs') ? { source, pairs: [{ symbol: new URL(url, 'http://x').searchParams.get('symbol'), name: 'A coin' }] } : {}) })))
  const series = () => seriesLog.filter((s) => !s.removed && s.kind === 'hist' && s.rows?.length === XRP.length).at(-1)
  const volume = () => series()?.rows

  it("CoinGecko's coin: the pane is there with no bar in it, not a row of zeros", async () => {
    listedAs('CoinGecko')
    render(<StockChart sym="ASTERUSD" tf="D" barsOverride={XRP.map((b) => ({ ...b, v: 0 }))} settingsOverride={CANDLES} volumePaneByDefault />)
    await vi.waitFor(() => expect(volume()?.every((r) => r.time && !('value' in r))).toBe(true), { timeout: 4000 })
    expect(series().valued).toBe(false)      // a new series: the old one's axis would keep the numbers of the zeros it held
    expect(seriesLog.filter((s) => !s.removed && s.kind === 'hist').length).toBe(1)
    await vi.waitFor(() => expect(document.body.textContent).toContain('Volume: none. Data provided by CoinGecko'), { timeout: 4000 })
  })

  it("CONTROL: FMP's coin draws its volume", async () => {
    listedAs('FMP')
    render(<StockChart sym="XRPUSD" tf="D" barsOverride={XRP} settingsOverride={CANDLES} volumePaneByDefault />)
    await vi.waitFor(() => expect(volume()?.at(-1).value).toBe(1000), { timeout: 4000 })
    await settle()
    expect(volume().at(-1).value).toBe(1000)
  })
})

describe('a chart that leaves a coin', () => {
  // the coin's decimals are kept in the chart's state: a widget that moves on to a stock must not keep them
  it('moving from a coin to a stock puts the plain default (cents) back', async () => {
    const { rerender } = render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(9), { timeout: 4000 })
    rerender(<StockChart sym="AAPL" tf="D" barsOverride={mk(47.5)} settingsOverride={CANDLES} />)
    await vi.waitFor(() => expect(axisFormat()?.precision ?? 2).toBe(2), { timeout: 4000 })
    await settle()
    for (const s of onMain()) expect(s.options().priceFormat?.precision ?? 2, s.kind).toBe(2)
  })
})

describe("the member's Price decimals and a host's format beside it", () => {
  it('under a dollar the member can ask for more decimals than the price needs, never fewer', async () => {
    const two = { ...CANDLES, scaleTime: { priceDecimals: 2 } }
    render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={two} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(9), { timeout: 4000 })
  })

  it("from a dollar up the member's setting decides", async () => {
    const three = { ...CANDLES, scaleTime: { priceDecimals: 3 } }
    render(<StockChart sym="XRPUSD" tf="D" barsOverride={XRP} settingsOverride={three} roundTheClock />)
    await vi.waitFor(() => expect(axisFormat()?.precision).toBe(3), { timeout: 4000 })
    await settle()
    expect(axisFormat()?.precision).toBe(3)
  })

  it("a host's own format still wins", async () => {
    render(<StockChart sym="PEPEUSD" tf="D" barsOverride={PEPE} settingsOverride={CANDLES} roundTheClock priceFormat={WHOLE} />)
    await vi.waitFor(() => expect(axisFormat()?.type).toBe('custom'), { timeout: 4000 })
    await settle()
    expect(axisFormat()?.type).toBe('custom')
  })
})

// The legend is drawn from a crosshair the chart library reports, which this mock never does, so the text half reads
// SOURCE (as StockChart.pairLiveCandle.rail.test.js does). The screen check: PEPEUSD on the local preview, 2026-12-07
// (legend O 0.000003601, EMA 9 0.000003412, the header 0.000003595).
describe("the chart's own text follows the scale", () => {
  const src = fs.readFileSync(path.join(HERE, 'StockChart.jsx'), 'utf8').replace(/\r\n/g, '\n')

  it("the text's decimals are the scale's for a pair and cents for everything else", () => {
    expect(src).toMatch(/const _ownDecimals = .*roundTheClock/)
    expect(src).toMatch(/const legendDigits = \(_ownDecimals && priceFormat\?\.type === 'price' && priceFormat\.precision > 2\) \? priceFormat\.precision : 2\n/)
  })

  it('open, high, low and close are written with them, on both legend layouts', () => {
    for (const k of ['open', 'high', 'low', 'close']) {
      expect(src.split(`crosshairData.${k}?.toFixed(legendDigits)`).length - 1, k).toBe(2)
      expect(src).not.toContain(`crosshairData.${k}?.toFixed(2)`)
    }
  })

  it('so are the change, the averages, the measure readout and a price-pane indicator value', () => {
    expect(src.split('change: change.toFixed(legendDigitsRef.current)').length - 1).toBe(2)
    expect(src).not.toContain('change: change.toFixed(2)')
    expect(src.split("value={ov.value != null ? ov.value.toFixed(legendDigits) : ''}").length - 1).toBe(2)
    expect(src).toContain('Math.abs(measureReadout.dollar).toFixed(legendDigits)')
    expect(src).toMatch(/\? \{ \.\.\.c, valueText: c\.value\.toFixed\(legendDigits\) \} : c\)\)/)
  })

  it('every legend layout asks readoutIsUp for the sign and the colour, never the rounded change', () => {
    expect(src).not.toContain('parseFloat(crosshairData.change)')
    expect(src.split('readoutIsUp(crosshairData)').length - 1).toBe(4)
  })

  it('CONTROL: percent readouts stay at two decimals', () => {
    expect(src).toContain("changePct: changePct == null ? '' : changePct.toFixed(2)")
  })

  it('the volume legend counts in billions, as its axis does', () => {
    expect(src).toMatch(/const VOLUME_TIERS = Object\.freeze\(\[\n\s+Object\.freeze\(\{ at: 1e9, suffix: 'B', decimals: 2 \}\),/)
  })
})
