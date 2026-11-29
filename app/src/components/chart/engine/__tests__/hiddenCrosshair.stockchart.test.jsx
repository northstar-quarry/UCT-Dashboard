import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import bars200 from '../../../../pages/parityBars/ramp200.json'
import { legendTextOf } from './legendProbe'

// (2026-11-29) A CHART ON A HIDDEN LAYER TAKES NO CROSSHAIR EVENT (StockChart's crosshair effect). The cloud rig's LoAF
// attribution found a 292 ms `CANVAS.onmouseleave` inside an arrow press: a double-buffered flip swaps the layers under a
// still pointer, the OLD front's canvas gets a mouseleave, and the empty-state branch re-rendered the hidden chart in the
// press. Rails: H1 a hidden chart ignores crosshair events (control: a shown one takes them); H2 the readout a hidden
// chart still holds is cleared in the SAME task its layer is shown; H3 while hidden it is cleared in idle time.
const H = vi.hoisted(() => ({
  addSeriesCalls: [],
  crosshairHandlers: [],
  clickHandlers: [],
  chartContainers: [],
  reset() {
    H.addSeriesCalls.length = 0
    H.crosshairHandlers.length = 0
    H.clickHandlers.length = 0
    H.chartContainers.length = 0
  },
}))

vi.mock('lightweight-charts', () => {
  const makeSeries = (ctor, options) => {
    const s = {
      __ctor: ctor,
      __options: { ...(options || {}) },
      setData: () => {}, update: () => {},
      applyOptions: (o) => { Object.assign(s.__options, o || {}) },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => s.__options,
      moveToPane: () => {}, getPane: () => ({ getHeight: () => 300 }),
      dataByIndex: () => null,
    }
    return s
  }
  const timeScaleBase = {
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {},
    getVisibleLogicalRange: () => null, getVisibleRange: () => null, setVisibleRange: () => {},
    scrollToPosition: () => {}, scrollPosition: () => 0,
    timeToCoordinate: () => 0, coordinateToTime: () => null,
    logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    options: () => ({}), width: () => 600, height: () => 40, barSpacing: () => 6,
  }
  const timeScale = new Proxy(timeScaleBase, {
    get: (t, p) => {
      if (p in t) return t[p]
      if (typeof p === 'symbol' || p === 'then') return undefined
      return () => undefined
    },
  })
  const chart = {
    addSeries: (ctor, options, paneIndex) => {
      const s = makeSeries(ctor, options)
      H.addSeriesCalls.push({ ctor, options, paneIndex, series: s })
      return s
    },
    addCustomSeries: (_impl, options, paneIndex) => {
      const s = makeSeries('custom', options)
      H.addSeriesCalls.push({ ctor: 'custom', options, paneIndex, series: s })
      return s
    },
    removeSeries: () => {},
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: (fn) => { H.crosshairHandlers.push(fn) },
    unsubscribeCrosshairMove: (fn) => {
      const i = H.crosshairHandlers.indexOf(fn); if (i >= 0) H.crosshairHandlers.splice(i, 1)
    },
    // ⭐ CAPTURED, NOT SWALLOWED — the sibling suites stub this to a no-op, which
    // is exactly why none of them could have caught a click-pin that never fires.
    subscribeClick: (fn) => { H.clickHandlers.push(fn) },
    unsubscribeClick: (fn) => {
      const i = H.clickHandlers.indexOf(fn); if (i >= 0) H.clickHandlers.splice(i, 1)
    },
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: (el) => { H.chartContainers.push(el); return chart },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: 'CandlestickSeries', HistogramSeries: 'HistogramSeries', LineSeries: 'LineSeries',
    AreaSeries: 'AreaSeries', BaselineSeries: 'BaselineSeries', BarSeries: 'BarSeries',
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
  }
})

vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const CANVAS_2D_NOOPS = [
  'clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc',
  'stroke', 'fill', 'save', 'restore', 'setLineDash', 'translate', 'scale', 'rotate', 'setTransform',
  'quadraticCurveTo', 'bezierCurveTo', 'ellipse', 'rect', 'clip', 'drawImage', 'putImageData',
]
HTMLCanvasElement.prototype.getContext = function getContext() {
  const ctx = {
    canvas: null, measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop: () => {} }), getImageData: () => ({ data: [] }),
  }
  for (const m of CANVAS_2D_NOOPS) ctx[m] = () => {}
  return ctx
}

beforeEach(() => {
  cleanup()
  H.reset()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})

const { default: StockChart } = await import('../../../StockChart')

const { createBoardVisibility, BoardVisibilityContext } = await import('../../boardVisibility')
const BARS = bars200.bars
const eventAt = (close) => {
  const candle = H.addSeriesCalls.find(c => c.ctor === 'CandlestickSeries')
  expect(candle, 'no candle series: the chart never drew').toBeTruthy()
  return { time: BARS.at(-1).t, point: { x: 100, y: 100 }, logical: BARS.length - 1, seriesData: new Map([[candle.series, { open: 1, high: 2, low: 0.5, close }]]) }
}
const LEAVE = { point: undefined, time: undefined, seriesData: new Map() }
const fire = (ev) => { for (const fn of [...H.crosshairHandlers]) fn(ev) }
const pump = async (n = 12) => { for (let i = 0; i < n; i++) { await act(async () => { await new Promise(r => setTimeout(r, 20)) }) } }
const draw = (vis, onCrosshairMove = null) => render(
  <BoardVisibilityContext.Provider value={vis}>
    <StockChart sym="AAPL" tf="D" barsOverride={BARS} alwaysShowLegend onCrosshairMove={onCrosshairMove} />
  </BoardVisibilityContext.Provider>,
)
const hovered = async (close) => { await act(async () => { fire(eventAt(close)) }); await pump(3) }

describe('a chart on a hidden layer takes no crosshair event', () => {
  it('H1 control: a SHOWN layer chart takes the hover and the leave', async () => {
    const vis = createBoardVisibility({ layer: true })
    const view = draw(vis)
    await pump(3)
    await hovered(7.77)
    expect(legendTextOf(view), 'the harness cannot show a hover readout: the case is vacuous').toContain('7.77')
    await act(async () => { fire(LEAVE) })
    expect(legendTextOf(view)).not.toContain('7.77')
  })

  it('H1 (red first) a HIDDEN layer chart ignores a hover', async () => {
    const vis = createBoardVisibility({ layer: true })
    const view = draw(vis)
    await pump(3)
    act(() => { vis.flip('hidden') })
    await act(async () => { fire(eventAt(9.99)) })
    await pump(2)
    expect(legendTextOf(view), 'a hidden chart took a hover').not.toContain('9.99')
  })

  it('H2 (red first) the readout a hidden chart still holds is gone in the SAME task it is shown', async () => {
    const vis = createBoardVisibility({ layer: true })
    const view = draw(vis)
    await pump(3)
    await hovered(7.77)
    act(() => { vis.flip('hidden') })
    act(() => { vis.flip('visible') })
    expect(legendTextOf(view), 'the shown chart kept a stale crosshair readout').not.toContain('7.77')
  })

  it('H3 while hidden the readout is cleared in idle time, not in the hide', async () => {
    const vis = createBoardVisibility({ layer: true })
    const view = draw(vis)
    await pump(3)
    await hovered(7.77)
    act(() => { vis.flip('hidden') })
    expect(legendTextOf(view), 'cleared in the hide itself: it must wait for idle time').toContain('7.77')
    await pump(20)
    expect(legendTextOf(view), 'never cleared while hidden').not.toContain('7.77')
  })

  it('H4 (red first) the flip tells the linked charts ONCE that the hovered chart was left; a synced-only chart tells nothing', async () => {
    const vis = createBoardVisibility({ layer: true })
    const bus = vi.fn()
    const view = draw(vis, bus)
    await pump(3)
    fireEvent.mouseEnter(H.chartContainers.at(-1))
    await hovered(7.77)
    expect(bus.mock.calls.some(([p]) => p != null), 'the harness never sent a hover to the bus: vacuous').toBe(true)
    bus.mockClear()
    act(() => { vis.flip('hidden') })
    expect(bus.mock.calls.filter(([p]) => p == null).length, 'the flip did not tell the bus once').toBe(1)
    await act(async () => { fire(LEAVE) })
    await pump(3)
    expect(bus.mock.calls.filter(([p]) => p == null).length, 'the hidden chart told the bus again').toBe(1)
    // control: a chart that was never hovered by the local pointer tells nothing at its hide
    const vis2 = createBoardVisibility({ layer: true })
    const bus2 = vi.fn()
    cleanup(); H.reset()
    draw(vis2, bus2)
    await pump(3)
    act(() => { vis2.flip('hidden') })
    expect(bus2).not.toHaveBeenCalledWith(null)
  })
})
