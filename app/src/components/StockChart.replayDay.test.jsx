// (2027-01-02, `uct.press.replayDay`) THE REAL CHART IN A DATE REPLAY, AS THE WIDGET'S TWO CHARTS HOLD IT (chart/useDoubleBuffer, chart/replaySeat).
//   P1 each pass reports both days: the one the bars were loaded to and the one they are cut at, which the step bar moves
//   P2 CONTROL: no replay, neither
//   P3 the step bar goes from one chart to the other (a ticker press shows the prepared one): the same seat in its first picture and after it
//      has measured, though the other chart's price scale is wider
//   P4 CONTROL: without a shared seat each chart has its own, and only once measured
//   P5 a chart whose price scale is not drawn yet sets no seat for the other
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, screen } from '@testing-library/react'

const lw = vi.hoisted(() => ({ made: 0, scales: [] }))
vi.mock('lightweight-charts', () => {
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    dataByIndex: () => null, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }), moveToPane: () => {},
    barsInLogicalRange: () => null, data: () => [], seriesType: () => 'Candlestick', priceFormatter: () => ({ format: (p) => String(p) }),
  }
  const timeScale = {
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null, setVisibleRange: () => {},
    scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0,
    coordinateToTime: () => null, resetTimeScale: () => {}, options: () => ({}), width: () => 600, subscribeVisibleTimeRangeChange: () => {},
    unsubscribeVisibleTimeRangeChange: () => {}, getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0, timeToIndex: () => 0,
    height: () => 30, scrollPosition: () => 0,
  }
  const make = (container) => {
    const n = lw.made++
    const el = document.createElement('div')
    container?.appendChild?.(el)
    const add = () => series
    return {
      addSeries: add, addCandlestickSeries: add, addHistogramSeries: add, addLineSeries: add, addAreaSeries: add, addBarSeries: add, removeSeries: () => {},
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => lw.scales[n] ?? 60 }), timeScale: () => timeScale,
      subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {}, chartElement: () => el,
      panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }], resize: () => {}, remove: () => {},
      takeScreenshot: () => document.createElement('canvas'),
    }
  }
  return {
    createChart: make, ColorType: { Solid: 'solid', VerticalGradient: 'gradient' }, CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 }, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {},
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
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {} }))

const { default: StockChart } = await import('./StockChart')
const { LayerPaintContext } = await import('./chart/layerPaint')
const { createReplaySeat } = await import('./chart/replaySeat')

const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)
const BARS = Object.freeze(Array.from({ length: 60 }, (_, i) => Object.freeze({ t: day(i), o: 10, h: 11, l: 9, c: 10, v: 1000 })))
const CTL = Object.freeze({ active: true, playing: false, driving: false, speed: 1, step: () => {}, play: () => {}, setSpeed: () => {}, exit: () => {}, start: () => {} })
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

beforeEach(() => {
  cleanup()
  lw.made = 0; lw.scales = []
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({}) })))
  // the pane as a browser lays it out (jsdom has no layout): 1000 x 600
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON: () => ({}) }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('what a pass reports to the widget', () => {
  const one = (p, report) => (
    <LayerPaintContext.Provider value={report}>
      <StockChart sym="AAA" tf="D" chartId="replay-day" barsOverride={BARS} liveUpdates={false} {...p} />
    </LayerPaintContext.Provider>
  )
  it('P1 the day loaded to and the day shown; a step moves the second alone', async () => {
    const said = []
    const report = (r) => said.push([r.cutoff ?? null, r.shown ?? null])
    const view = render(one({ replayCutoff: day(40), replayViewCutoff: day(30), replayControls: CTL }, report))
    await wait(60)
    expect(said.at(-1)).toEqual([day(40), day(30)])
    view.rerender(one({ replayCutoff: day(40), replayViewCutoff: day(31), replayControls: CTL }, report))
    await wait(60)
    expect(said.at(-1)).toEqual([day(40), day(31)])
    // no day of its own: the day loaded to
    view.rerender(one({ replayCutoff: day(40), replayViewCutoff: null, replayControls: CTL }, report))
    await wait(60)
    expect(said.at(-1)).toEqual([day(40), day(40)])
  })
  it('P2 CONTROL: no replay', async () => {
    const said = []
    render(one({}, (r) => said.push([r.cutoff ?? null, r.shown ?? null])))
    await wait(60)
    expect(said.length, 'NON-VACUITY: it reported').toBeGreaterThan(0)
    expect(said.at(-1)).toEqual([null, null])
  })
})

describe('the step bar\'s seat over a press that shows the other chart', () => {
  const Two = ({ front, seat }) => [0, 1].map((i) => (
    <LayerPaintContext.Provider key={i} value={() => {}}>
      <div data-testid={`layer-${i}`}>
        <StockChart sym={i ? 'BBB' : 'AAA'} tf="D" chartId="replay-day" barsOverride={BARS} liveUpdates={false} replayCutoff={day(40)} replayViewCutoff={day(30)}
          replayControls={i === front ? CTL : null} replaySeat={seat} />
      </div>
    </LayerPaintContext.Provider>
  ))
  const bar = () => screen.queryByRole('toolbar', { name: 'Replay controls' })
  const at = () => [bar()?.closest('[data-testid]')?.dataset.testid, bar()?.style.left, bar()?.style.bottom]

  it('P3 the other chart\'s price scale is wider: the bar stays where it stood, in the first picture and after', async () => {
    lw.scales = [60, 76]
    const seat = createReplaySeat()
    const view = render(<Two front={0} seat={seat} />)
    await wait(80)
    expect(at()).toEqual(['layer-0', '470px', '40px'])
    view.rerender(<Two front={1} seat={seat} />)
    expect(at(), 'the first picture').toEqual(['layer-1', '470px', '40px'])
    await wait(80)
    expect(at(), 'measured').toEqual(['layer-1', '470px', '40px'])
    view.rerender(<Two front={0} seat={seat} />)
    await wait(80)
    expect(at(), 'and back').toEqual(['layer-0', '470px', '40px'])
  })
  it('P4 CONTROL: no shared seat: each its own, once measured', async () => {
    lw.scales = [60, 76]
    const view = render(<Two front={0} seat={null} />)
    await wait(80)
    expect(at()).toEqual(['layer-0', '470px', '40px'])
    view.rerender(<Two front={1} seat={null} />)
    await wait(80)
    expect(at()).toEqual(['layer-1', '462px', '40px'])
  })
  it('P5 a chart that has no price scale yet keeps its guess to itself', async () => {
    lw.scales = [0, 76]
    const seat = createReplaySeat()
    const view = render(<Two front={0} seat={seat} />)
    await wait(80)
    expect(at()).toEqual(['layer-0', '500px', '40px'])
    expect(seat.geom()).toBe(null)
    view.rerender(<Two front={1} seat={seat} />)
    await wait(80)
    expect(at()).toEqual(['layer-1', '462px', '40px'])
  })
})
