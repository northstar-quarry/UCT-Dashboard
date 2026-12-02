// ⚡ (2026-12-02, the pan and the mount) TWO WHOLE-StockChart RENDERS THAT PRINTED NOTHING NEW.
//
// A. THE LEGEND'S PRICE-AXIS RESERVE. The legend box stops short of the right price axis by a `max-width` built from
//    the measured axis width. That width was React state: its first report (every chart mount) and each later change
//    (a label outgrowing the pinned axis mid-pan) re-rendered the whole StockChart to change one style property.
//    Now a ref and one style write on the legend element; wider is taken at once, narrower after the width rested.
// B. THE COMPARISON LEGEND'S FRAMED PERCENT. With a comparison on, every range frame handed React a fresh array of
//    the same symbols and percents: one StockChart render per frame, also when the visible edges had not left their
//    bars. Now a list that reads the same is the same state.
// StockChart renders are counted by a hook its body calls once per render (the switchRenders rail's counter).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'

const S = vi.hoisted(() => ({ paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [], rangeSubs: [], scRenders: 0, container: null }))
// THE RENDER COUNTER: StockChart calls this hook once per render of its body, and nothing else calls it
vi.mock('./chart/legacyLiveWriters', async (orig) => {
  const m = await orig()
  return { ...m, useLegacyDailyTickE: (...a) => { S.scRenders++; return m.useLegacyDailyTickE(...a) } }
})

vi.mock('lightweight-charts', () => {
  const makeSeries = (isVolume) => ({
    setData: () => {}, update: () => {}, applyOptions: () => {}, options: () => ({}),
    // the VOLUME series answers with the pane the test says it is in (null = not created yet)
    getPane: () => (isVolume
      ? (S.volPane == null ? null : { paneIndex: () => S.volPane, getHeight: () => S.paneHeights[S.volPane] || 0, setStretchFactor: () => {}, getSeries: () => [] })
      : { paneIndex: () => 0, getHeight: () => S.paneHeights[0], setStretchFactor: () => {}, getSeries: () => [] }),
    priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
    priceFormatter: () => ({ format: (v) => String(v) }), data: () => [], moveToPane: () => {},
  })
  const Histogram = { __volume: true }
  const chart = {
    addSeries: (type) => makeSeries(type === Histogram), addCustomSeries: () => makeSeries(true), removeSeries: () => {},
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => S.axisW, options: () => ({ visible: S.axisVisible }) }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: (fn) => { S.rangeSubs.push(fn) },
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => S.axisH,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
      subscribeSizeChange: (fn) => { S.sizeSubs.push(fn) }, unsubscribeSizeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => S.paneHeights.map((h, i) => ({ getHeight: () => h, paneIndex: () => i, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], attachPrimitive: () => {} })),
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return {
    createChart: (el) => { S.container = el; return chart },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: Histogram, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {},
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


const { default: StockChart, nextLegendAxisReserve, sameFramedComparisons, LEGEND_AXIS_SHRINK_REST_MS } = await import('./StockChart')

const bars = Array.from({ length: 60 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})
// the comparison's bars: a close that differs on every bar, so a new left edge is a new percent
const cmpBars = bars.map((b, i) => ({ ...b, c: 200 + i }))
const frames = (n = 4) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) })
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const NOOP = () => {}
const SETTINGS_CMP = { comparisonSymbols: [{ sym: 'CMPX', enabled: true, color: '#3aa0ff', scaleMode: 'new' }] }
const mount = (settings = null) => render(
  <StockChart sym="ENPH" tf="D" barsOverride={bars} backgroundWarm={false} alwaysShowLegend
    settingsOverride={settings} onSettingsPersist={NOOP} />,
)
// the legend box: the one element that carries the axis reserve as its max-width
const reserved = () => [...document.querySelectorAll('div')].filter((d) => /^calc\(100% - \d+(\.\d+)?px\)$/.test(d.style.maxWidth))
const sizeChange = (w) => act(() => { S.axisW = w; for (const fn of [...S.sizeSubs]) fn() })

const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
afterEach(() => { Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight) })
beforeEach(() => {
  cleanup()
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  Object.assign(S, { paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [], rangeSubs: [] })
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(String(url).includes('/api/bars/CMPX') ? { bars: cmpBars } : {}),
  })))
})

describe('the price-axis reserve of the legend is one style write, never a StockChart render', () => {
  it('A1 the legend carries the measured axis width as its max-width once the chart reports it', async () => {
    mount()
    await vi.waitFor(() => expect(reserved()).toHaveLength(1), { timeout: 5000 })
    expect(reserved()[0].style.maxWidth).toBe('calc(100% - 90px)')   // 14 + 76
  })

  it('A2 (red first) a label flapping between two widths re-renders StockChart zero times', async () => {
    mount()
    await vi.waitFor(() => expect(reserved()).toHaveLength(1), { timeout: 5000 })
    await frames(); await wait(50); await frames()
    const before = S.scRenders
    for (let i = 0; i < 10; i++) await sizeChange(i % 2 ? 76 : 84)
    await frames()
    expect(S.scRenders - before, 'StockChart renders over 10 axis width changes').toBe(0)
  })

  it('A3 a wider axis is reserved at once; a narrower one only after the width rested, and then exactly', async () => {
    mount()
    await vi.waitFor(() => expect(reserved()).toHaveLength(1), { timeout: 5000 })
    const legend = reserved()[0]
    await sizeChange(84)
    expect(legend.style.maxWidth, 'grown in the same task').toBe('calc(100% - 98px)')
    await sizeChange(76)
    expect(legend.style.maxWidth, 'not narrowed mid-pan').toBe('calc(100% - 98px)')
    await sizeChange(84)
    await sizeChange(76)
    await wait(LEGEND_AXIS_SHRINK_REST_MS + 80)
    expect(legend.style.maxWidth, 'the reserve at rest is the axis the chart ended on').toBe('calc(100% - 90px)')
  })

  it('A6 a width that came back before the rest keeps its reserve (the pending narrowing is dropped)', async () => {
    mount()
    await vi.waitFor(() => expect(reserved()).toHaveLength(1), { timeout: 5000 })
    const legend = reserved()[0]
    await sizeChange(84)
    await sizeChange(76)
    await sizeChange(84)
    await wait(LEGEND_AXIS_SHRINK_REST_MS + 80)
    expect(legend.style.maxWidth, 'the axis is 84 wide: the legend must still stop short of it').toBe('calc(100% - 98px)')
  })

  it('A4 a React render does not take the reserve off the legend', async () => {
    const view = mount()
    await vi.waitFor(() => expect(reserved()).toHaveLength(1), { timeout: 5000 })
    await sizeChange(84)
    const before = S.scRenders
    view.rerender(<StockChart sym="ENPH" tf="D" barsOverride={bars} backgroundWarm={false} alwaysShowLegend
      settingsOverride={{ textSize: 12 }} onSettingsPersist={NOOP} />)
    await frames()
    expect(S.scRenders, 'the control: StockChart did render').toBeGreaterThan(before)
    expect(reserved()).toHaveLength(1)
    expect(reserved()[0].style.maxWidth).toBe('calc(100% - 98px)')
  })

  // (review of #3752) A LEGEND THAT MOUNTS AFTER THE WIDTH WAS MEASURED: in 'hold' mode the box exists only while the
  // pointer is down, so the reserve is measured with no legend on screen and the legend's ref callback is the only writer
  it('A7 a legend mounted after the axis was measured (hold mode, the press) takes the reserve as it mounts', async () => {
    mount({ header: { legendMode: 'hold' } })
    await vi.waitFor(() => expect(S.sizeSubs.length, 'SCENE: the axis width was measured').toBeGreaterThan(0), { timeout: 5000 })
    await frames(); await wait(50); await frames()
    // the legend box: its first class is the module's `legend` (`_legend_<hash>` under vitest)
    const legends = () => [...document.querySelectorAll('div')].filter((d) => /^_?legend(_|$)/.test(String(d.className).split(' ')[0]))
    const before = legends().length
    expect(reserved(), 'SCENE: no legend before the press').toHaveLength(0)
    expect(S.container, 'SCENE: the chart container').toBeTruthy()
    act(() => { fireEvent.pointerDown(S.container, { button: 0 }) })
    await frames()
    expect(legends().length, 'NON-VACUITY: the press mounted the legend').toBeGreaterThan(before)
    expect(reserved()).toHaveLength(1)
    expect(reserved()[0].style.maxWidth).toBe('calc(100% - 90px)')   // 14 + 76
  })

  it('A5 the rule: grow now, shrink later, within a pixel keep', () => {
    expect(nextLegendAxisReserve(0, 76)).toEqual({ now: 76 })
    expect(nextLegendAxisReserve(76, 84)).toEqual({ now: 84 })
    expect(nextLegendAxisReserve(84, 76)).toEqual({ later: 76 })
    expect(nextLegendAxisReserve(76, 76.8)).toEqual({})
    expect(nextLegendAxisReserve(76, 75.2)).toEqual({})
    expect(nextLegendAxisReserve(76, 0)).toEqual({ later: 0 })
    expect(nextLegendAxisReserve(76, NaN)).toEqual({ later: 0 })
  })
})

describe('the framed percent of a comparison is new state only when it reads differently', () => {
  const cmpReady = async () => {
    await vi.waitFor(() => expect(global.fetch.mock.calls.some((c) => String(c[0]).includes('/api/bars/CMPX'))).toBe(true), { timeout: 5000 })
    await wait(100); await frames(); await wait(50); await frames()
  }
  const rangeChange = async (range) => { act(() => { for (const fn of [...S.rangeSubs]) fn(range) }); await frames(2) }

  it('B1 (red first) range frames that leave the visible edges on the same bars re-render StockChart zero times', async () => {
    mount(SETTINGS_CMP)
    await cmpReady()
    await rangeChange({ from: 10, to: 59 })
    await rangeChange({ from: 10.2, to: 59 })
    await wait(150); await frames()
    const before = S.scRenders
    for (let i = 0; i < 8; i++) await rangeChange({ from: 10 + (i % 2) * 0.2, to: 59 })
    expect(S.scRenders - before, 'StockChart renders over 8 range frames on the same two bars').toBe(0)
  })

  it('B2 the control: a new left bar is a new percent, and StockChart renders it', async () => {
    mount(SETTINGS_CMP)
    await cmpReady()
    await rangeChange({ from: 10, to: 59 })
    const before = S.scRenders
    await rangeChange({ from: 20, to: 59 })
    expect(S.scRenders - before, 'StockChart renders for a moved left edge').toBeGreaterThan(0)
  })

  it('B3 the comparison: same symbol, colour, percent and group in the same order', () => {
    const a = [{ sym: 'SPY', color: '#fff', pct: 1.5, group: null }, { sym: 'QQQ', color: '#000', pct: null, group: 'G' }]
    expect(sameFramedComparisons(a, a.map((x) => ({ ...x })))).toBe(true)
    expect(sameFramedComparisons(a, [{ ...a[0], pct: 1.6 }, a[1]])).toBe(false)
    expect(sameFramedComparisons(a, [{ ...a[0], color: '#111' }, a[1]])).toBe(false)
    expect(sameFramedComparisons(a, [a[0], { ...a[1], group: 'H' }])).toBe(false)
    expect(sameFramedComparisons(a, [a[0], { ...a[1], pct: 0 }])).toBe(false)
    expect(sameFramedComparisons(a, [a[1], a[0]])).toBe(false)
    expect(sameFramedComparisons(a, [a[0]])).toBe(false)
    expect(sameFramedComparisons([], [])).toBe(true)
  })
})
