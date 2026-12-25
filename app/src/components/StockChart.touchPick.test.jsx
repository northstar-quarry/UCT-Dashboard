import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'

// ROUND-3 #7 (lane CH): on a phone or an iPad the armed chart modes said "Click" AND ignored a finger outright (both
// pointerdown handlers returned on any non-mouse pointer), so "Set replay cutoff" and "Highlight time period" were dead
// on touch. Now a TAP picks the replay cutoff, two TAPS mark a period, a finger that moves (a pan) picks nothing, and
// the hint reads "Tap" on a coarse pointer. Driven on the real StockChart with the onChartTap test's chart stand-in
// (coordinateToLogical = x / 10, so x 10 is the second bar).

let clickHandlers
let unsubscribed
vi.mock('lightweight-charts', () => {
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: (y) => 100 + y, options: () => ({}),
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, coordinateToLogical: (x) => x / 10,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: (h) => { clickHandlers.push(h) }, unsubscribeClick: (h) => { unsubscribed.push(h); clickHandlers = clickHandlers.filter((x) => x !== h) },
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {}, createSeriesMarkers: () => ({ setMarkers: () => {} }),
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

const bars = [
  { t: '2026-08-01', o: 10, h: 11, l: 9, c: 10, v: 1000 },
  { t: '2026-08-02', o: 10.2, h: 11.5, l: 10, c: 11, v: 1000 },
  { t: '2026-08-03', o: 11.1, h: 12.5, l: 11, c: 12, v: 1000 },
]

beforeEach(() => {
  cleanup()
  clickHandlers = []
  unsubscribed = []
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(String(url).includes('/api/bars') ? { bars } : {}),
  })))
})


const setCoarse = (coarse) => {
  window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)' ? coarse : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
}
let savedMM
beforeEach(() => { savedMM = window.matchMedia })
afterEach(() => { window.matchMedia = savedMM })

const plot = () => document.querySelector('[data-guide="chart.plot"]')
const ptr = (target, type, { x, y = 50, pointerType = 'touch', id = 7, isPrimary = true } = {}) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(e, 'pointerType', { value: pointerType })
  Object.defineProperty(e, 'pointerId', { value: id })
  Object.defineProperty(e, 'isPrimary', { value: isPrimary })
  target.dispatchEvent(e)
}
const tap = (x, opts = {}) => { ptr(plot(), 'pointerdown', { x, ...opts }); ptr(window, 'pointerup', { x: x + (opts.move || 0), ...opts }) }
const ready = async () => {
  await vi.waitFor(() => expect(clickHandlers.length).toBeGreaterThan(0), { timeout: 4000 })
  await new Promise((r) => setTimeout(r, 80))
}

describe('StockChart armed modes on touch', () => {
  it('replay: a finger TAP picks the cutoff bar; a pan picks nothing', async () => {
    setCoarse(true)
    const picked = vi.fn()
    render(<StockChart sym="AAPL" tf="D" replayPick onReplayCutoffPicked={picked} />)
    await ready()
    tap(10, { move: 40 })            // the finger panned the chart
    expect(picked).not.toHaveBeenCalled()
    tap(10)
    expect(picked).toHaveBeenCalledWith('2026-08-02')
  })

  it('replay: a mouse still picks with press and release', async () => {
    setCoarse(false)
    const picked = vi.fn()
    render(<StockChart sym="AAPL" tf="D" replayPick onReplayCutoffPicked={picked} />)
    await ready()
    ptr(plot(), 'pointerdown', { x: 20, pointerType: 'mouse' })
    ptr(window, 'pointerup', { x: 20, pointerType: 'mouse' })
    expect(picked).toHaveBeenCalledWith('2026-08-03')
  })

  it('period: two finger taps mark the period (first bar, last bar); a second finger is ignored', async () => {
    setCoarse(true)
    const sel = vi.fn()
    render(<StockChart sym="AAPL" tf="D" periodSelect onPeriodSelected={sel} />)
    await ready()
    tap(20)
    expect(sel).not.toHaveBeenCalled()
    tap(0, { isPrimary: false, id: 9 })   // a pinch's second finger
    expect(sel).not.toHaveBeenCalled()
    tap(0)
    expect(sel).toHaveBeenCalledTimes(1)
    const [lo, hi, pct] = sel.mock.calls[0]
    expect([lo, hi]).toEqual([20260801, 20260803])
    expect(pct).toBeCloseTo(20, 5)
  })

  it('the hint says Tap on a coarse pointer and Click on a mouse', async () => {
    setCoarse(true)
    const { unmount } = render(<StockChart sym="AAPL" tf="D" replayPick onReplayCutoffPicked={() => {}} onReplayPickCancel={() => {}} />)
    await ready()
    expect(screen.getByText('Tap the chart where price should cut off')).toBeTruthy()
    unmount(); cleanup()
    setCoarse(true)
    render(<StockChart sym="AAPL" tf="D" periodSelect onPeriodSelected={() => {}} onPeriodCancel={() => {}} />)
    await ready()
    expect(screen.getByText('Tap where the period starts, then tap where it ends')).toBeTruthy()
    cleanup()
    setCoarse(false)
    render(<StockChart sym="AAPL" tf="D" periodSelect onPeriodSelected={() => {}} onPeriodCancel={() => {}} />)
    await ready()
    expect(screen.getByText('Click, hold, and drag across the chart')).toBeTruthy()
  })
})
