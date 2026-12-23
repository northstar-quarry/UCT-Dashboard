import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'

// ROUND-3 #7 (lane CH) "tap a price, alert here": on the phone chart shell (`touchScrub`) a still finger on the PRICE
// AXIS offers "Set alert at <level>"; the offer opens the alert sheet with that level in the box. The hold NEVER
// creates an alert: no POST until the member presses Alert above / below in the sheet. A hold on the plot (the scrub),
// a finger that moves (an axis scale drag) and a chart without the shell prop offer nothing.
// Chart stand-in: the onChartTap test's (coordinateToPrice = 100 + y), with a 60 px price axis.

const H = vi.hoisted(() => ({ impact: 0 }))
vi.mock('./mobile/haptics', () => {
  const api = { tap: () => true, light: () => true, impact: () => { H.impact++; return true }, success: () => true, warn: () => true }
  return { default: api, ...api }
})

let clickHandlers
let unsubscribed
vi.mock('lightweight-charts', () => {
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 60 }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: (y) => 100 + y, options: () => ({}),
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 60 }),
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

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: { AAPL: { price: 150, prev_close: 148 } }, status: 'idle' }) }))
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


const plot = () => document.querySelector('[data-guide="chart.plot"]')
const ptr = (target, type, { x, y, id = 3 } = {}) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(e, 'pointerType', { value: 'touch' })
  Object.defineProperty(e, 'pointerId', { value: id })
  Object.defineProperty(e, 'isPrimary', { value: true })
  target.dispatchEvent(e)
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const posts = () => fetch.mock.calls.filter(([, init]) => init && String(init.method || 'GET').toUpperCase() === 'POST')
const mount = async (props) => {
  render(<StockChart sym="AAPL" tf="D" {...props} />)
  await vi.waitFor(() => expect(clickHandlers.length).toBeGreaterThan(0), { timeout: 4000 })
  await wait(80)
  plot().getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0 })
}
const hold = async (x, y, { moveTo = null, ms = 600 } = {}) => {
  ptr(plot(), 'pointerdown', { x, y })
  if (moveTo) ptr(window, 'pointermove', { x: moveTo[0], y: moveTo[1] })
  await wait(ms)
  ptr(window, 'pointerup', { x, y })
  await wait(30)
}

beforeEach(() => { H.impact = 0 })

describe('StockChart: hold the price axis to set an alert there', () => {
  it('a still hold on the axis offers the level, with a haptic, and creates nothing', async () => {
    await mount({ touchScrub: true })
    await hold(370, 80)
    expect(await screen.findByText('180.00')).toBeTruthy()
    expect(screen.getByTestId('axis-alert-offer').textContent).toContain('Set alert at 180.00')
    expect(H.impact).toBe(1)
    expect(posts()).toHaveLength(0)
  })

  it('the offer opens the alert sheet with the held level in the box; still no alert until a press', async () => {
    await mount({ touchScrub: true })
    await hold(380, 89.2)
    fireEvent.click(await screen.findByRole('button', { name: /Set alert at/ }))
    const box = await screen.findByLabelText('Alert price')
    expect(box.value).toBe('189.20')
    expect(posts()).toHaveLength(0)
  })

  it('a hold on the plot, a finger that moves, or a hold beside a lower pane offers nothing', async () => {
    await mount({ touchScrub: true })
    await hold(120, 80)                         // the plot: that hold is the scrub
    await hold(370, 80, { moveTo: [370, 120] }) // a scale drag on the axis
    await hold(370, 320)                        // below the price pane (300 px)
    expect(screen.queryByTestId('axis-alert-offer')).toBeNull()
    expect(H.impact).toBe(0)
  })

  it('only the phone shell (touchScrub) gets it', async () => {
    await mount({})
    await hold(370, 80)
    expect(screen.queryByTestId('axis-alert-offer')).toBeNull()
  })

  it('the dismiss button takes the offer away', async () => {
    await mount({ touchScrub: true })
    await hold(370, 80)
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('axis-alert-offer')).toBeNull()
  })
})
