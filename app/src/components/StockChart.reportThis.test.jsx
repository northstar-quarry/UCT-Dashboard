// A chart that cannot load its bars says so with Retry and a quiet "Report this" (2026-12-26, components/ReportThis.jsx):
// the sentence the member read is the report's first words. The harness is StockChart.studyMode.test.jsx's, so the
// component body really runs in jsdom.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'

const lw = vi.hoisted(() => ({ markerSets: [], opts: [], priceLines: [] }))

vi.mock('lightweight-charts', () => {
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: (o) => { lw.priceLines.push(o); return { ...o } }, removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    dataByIndex: () => null, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
    barsInLogicalRange: () => null, data: () => [], seriesType: () => 'Candlestick',
  }
  const timeScale = {
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {},
    getVisibleLogicalRange: () => null,
    setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
    unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
    resetTimeScale: () => {}, options: () => ({}), width: () => 600,
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0,
    timeToIndex: () => 0, height: () => 40, scrollPosition: () => 0,
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    removeSeries: () => {}, applyOptions: (o) => { lw.opts.push(o) }, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: (_el, o) => { lw.opts.push(o); return chart },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {},
    BaselineSeries: {}, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    createSeriesMarkers: (_s, m) => { lw.markerSets.push(m); return { setMarkers: (n) => { lw.markerSets.push(n) } } },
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
vi.mock('../utils/barsIDB', () => ({ idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b }))

vi.mock('../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../hooks/useTickerIpo', () => ({ default: () => null }))
vi.mock('./chart/useChartDrawings', () => ({
  default: () => {
    const noop = () => {}
    return { drawings: [], addDrawing: noop, removeDrawing: noop, updateDrawing: noop, clearAll: noop,
      undo: noop, redo: noop, snapshotHistory: noop, canUndo: false, canRedo: false, reorderDrawing: noop }
  },
}))

beforeEach(() => {
  cleanup()
  // every read fails: the bars never arrive
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })))
})

const { default: StockChart } = await import('./StockChart')
const { OPEN_REPORT_EVENT, markFeedbackMenuMounted } = await import('./feedbackDoor')

describe('StockChart: a chart that did not load', () => {
  it('says so, with Retry and a link that opens a report starting with that sentence', async () => {
    const release = markFeedbackMenuMounted()
    render(<StockChart sym="AAPL" tf="D" />)
    const said = await screen.findByText('Failed to load chart for AAPL', {}, { timeout: 15000 })
    const box = said.parentElement
    expect(within(box).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    fireEvent.click(within(box).getByRole('link', { name: 'Report this' }))
    const detail = await opened
    release()
    expect(detail.kind).toBe('problem')
    expect(detail.prefill).toBe('I got this message: "Failed to load chart for AAPL" ')
  }, 30000)

  it('a study chart never names its item in the report either', async () => {
    const release = markFeedbackMenuMounted()
    render(<StockChart sym="study-item-1" tf="D" studyMode />)
    const said = await screen.findByText('Failed to load the chart', {}, { timeout: 15000 })
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    fireEvent.click(within(said.parentElement).getByRole('link', { name: 'Report this' }))
    const detail = await opened
    release()
    expect(detail.prefill).toBe('I got this message: "Failed to load the chart" ')
    expect(detail.prefill).not.toContain('study-item-1')
  }, 30000)
})
