// A timeframe chosen by hand gives the keyboard back to its chart (2027-01-02; chart/keysToChart.js), MOUNTED: the real ChartPane with its real
// timeframe bar and menu around the real StockChart (lightweight-charts and the live feeds stubbed).
//
// Measured in a browser: 5 of 44 tickers typed after D and 5 were lost, each with the focus on the timeframe button. The bar stands outside the
// region that hears a typed ticker; only a press shown by a flip of the prepared chart carried the keyboard over.
//   K1 (red first) a timeframe button pressed with the mouse: after the paint, not in the press, and the next letter opens the ticker search
//   K2 (red first) the same from the "More timeframes" menu, whose row goes away with it
//   K3 (red first) the press hid this pane (a flip): the front's own focus is asked for
//   K4 CONTROL     pressed with the keyboard the button keeps it; a field the member went to meanwhile keeps it; a pane with no ticker search
//                  leaves it where it is
import { render, cleanup, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, getVisibleRange: () => null,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    ...real,
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {}, createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../../../hooks/usePreferences', async (importOriginal) => ({ ...(await importOriginal()), default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))

const openWith = vi.fn()
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_props, ref) => { useImperativeHandle(ref, () => ({ openWith: (...a) => openWith(...a) })); return <span>search</span> }) }
})

const { default: ChartPane } = await import('./ChartPane')
const { LayerFrontFocusContext } = await import('../layerPaint')

const N = 40
const bars = Array.from({ length: N }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: 10 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 1000 }))
beforeEach(() => {
  cleanup()
  openWith.mockClear()
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).includes('/api/bars') ? { bars } : {}) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const menuOf = () => document.querySelector('[role="dialog"][aria-label="Timeframes"]')
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
/** The pane in a layer of its own, its region, its timeframe buttons, and how often the chart was asked to take the keyboard. */
function mount({ onSymbolChange = () => {}, front = null } = {}) {
  const onTf = vi.fn()
  const view = render(<LayerFrontFocusContext.Provider value={front}><div data-testid="layer">
    <ChartPane sym="AAPL" tf="D" onTfChange={onTf} onSymbolChange={onSymbolChange} stored={{}} onStore={() => {}} />
  </div></LayerFrontFocusContext.Provider>)
  const region = view.container.querySelector('[role="region"][tabindex="0"]')
  const row = view.container.querySelector('[data-guide="chart.timeframe"]')
  const btn = [...row.querySelectorAll('button')].find((b) => b.textContent === '5m')
  expect([!!region, !!btn], 'NON-VACUITY: the chart and its 5m button').toEqual([true, true])
  return { ...view, onTf, region, btn, asked: vi.spyOn(region, 'focus') }
}
/** A press the way a browser makes it: the control takes the focus, then the click (`detail` 1 by the mouse, 0 by the keyboard). */
const press = (el, detail = 1) => { act(() => { el.focus() }); act(() => { fireEvent.click(el, { detail }) }) }

describe('a timeframe chosen by hand gives the keyboard back to the chart', () => {
  it('K1 (red first) pressed with the mouse: after the paint, and the next letter opens the ticker search', async () => {
    const { onTf, region, btn, asked } = mount()
    press(btn)
    expect(onTf).toHaveBeenCalledWith('5')
    expect([document.activeElement === btn, asked.mock.calls.length], 'nothing of it in the press').toEqual([true, 0])
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    expect(asked).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.activeElement, { key: 'N' })
    expect(openWith).toHaveBeenCalledWith('N')
  })

  it('K2 (red first) picked in the "More timeframes" menu', async () => {
    const { onTf, region, container } = mount()
    press(container.querySelector('[aria-label="More timeframes"]'))
    const row = [...menuOf().querySelectorAll('button')].find((b) => !b.getAttribute('aria-label') && !b.getAttribute('aria-current') && b.textContent.trim())
    press(row)
    expect(onTf).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(menuOf()).toBeNull())
    expect(document.activeElement).toBe(region)
    fireEvent.keyDown(document.activeElement, { key: 'a' })
    expect(openWith).toHaveBeenCalledWith('a')
  })

  it('K3 (red first) the press hid this pane: the front takes the keyboard', async () => {
    const front = vi.fn()
    const { btn, asked, getByTestId } = mount({ front })
    press(btn)
    getByTestId('layer').setAttribute('inert', '')   // (what a flip leaves of the layer that held the button)
    await vi.waitFor(() => expect(front).toHaveBeenCalledTimes(1))
    expect(asked).not.toHaveBeenCalled()
  })

  it('K4 CONTROL pressed with the keyboard, the button keeps it', async () => {
    const { onTf, btn, asked } = mount()
    press(btn, 0)
    expect(onTf).toHaveBeenCalledWith('5')
    await wait(400)
    expect([document.activeElement === btn, asked.mock.calls.length]).toEqual([true, 0])
  })

  it('K4 CONTROL a field the member went to meanwhile keeps it', async () => {
    const { btn, asked } = mount()
    const field = document.body.appendChild(document.createElement('input'))
    try {
      press(btn)
      act(() => { field.focus() })
      await wait(400)
      expect([document.activeElement === field, asked.mock.calls.length]).toEqual([true, 0])
    } finally { field.remove() }
  })

  it('K4 CONTROL a pane with no ticker search leaves it where it is', async () => {
    const { onTf, btn, asked } = mount({ onSymbolChange: null })
    press(btn)
    expect(onTf).toHaveBeenCalledWith('5')
    await wait(400)
    expect([document.activeElement === btn, asked.mock.calls.length]).toEqual([true, 0])
  })
})
