// Release 4 ("Report this bar"), spec C3 and H1, on the REAL StockChart: the row is built once as the chart's menu opens
// (chart/barReport.js) and handed, ready-made, to whichever menu the chart uses.
//   M1  a right click hands the row to the host's own menu (onBarContextMenu)
//   M2  with no host menu, the app-root menu's event (uct:chart-contextmenu) carries it
//   M3  the bar is the one under the crosshair; with no crosshair yet, the drawn bar at the pointer, else the nearest left
//   M4  the "..." door: the bar last held on (the crosshair moved over it, then the finger lifted), for 30 seconds
//   M5  the "..." door with nothing held: the newest drawn bar
//   M6  a symbol or a timeframe change forgets the held bar
//   M7  a Study chart has no row
//   M8  a builder that throws leaves no row and the menu still opens
//   M9  a line chart (the crosshair gives a time and no price) reports the held bar too
//   A1  the chart's outer element carries data-report-amounts exactly while the Journal's trade labels are drawn
// The library stand-in is stockChartWiring.test.jsx's, with a series that keeps its rows (dataByIndex, data).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent, act } from '@testing-library/react'
import bars200 from '../pages/parityBars/ramp200.json'
import intraday5m from '../pages/parityBars/intraday5m.json'

const T = vi.hoisted(() => ({
  containers: [], series: [], cross: [], logical: 0,
  openReport: vi.fn(), picks: [], items: [], throwOn: null, noHost: false,
  j2: { markers: [], priceLines: [] },
  reset() {
    T.containers.length = 0; T.series.length = 0; T.cross.length = 0; T.logical = 0
    T.openReport.mockClear(); T.picks.length = 0; T.items.length = 0; T.throwOn = null; T.noHost = false
    T.j2 = { markers: [], priceLines: [] }
  },
}))

vi.mock('lightweight-charts', () => {
  const drawn = (d) => !!d && (Number.isFinite(d.close) || Number.isFinite(d.value))
  const makeSeries = (ctor, options) => {
    const s = {
      __ctor: ctor, __opts: { ...(options || {}) }, __data: [],
      setData: (d) => { s.__data = [...(d || [])] },
      update: (p) => {
        if (!p) return
        const last = s.__data[s.__data.length - 1]
        if (last && last.time === p.time) s.__data = [...s.__data.slice(0, -1), p]
        else s.__data = [...s.__data, p]
      },
      // the library's own contract: 0 = the bar AT the index or null; -1 = the nearest bar at or left of it; 1 = right
      dataByIndex: (index, direction = 0) => {
        const rows = s.__data
        if (direction === 0) return drawn(rows[index]) ? rows[index] : null
        const step = direction < 0 ? -1 : 1
        const from = direction < 0 ? Math.min(rows.length - 1, index) : Math.max(0, index)
        for (let i = from; i >= 0 && i < rows.length; i += step) if (drawn(rows[i])) return rows[i]
        return null
      },
      data: () => s.__data,
      applyOptions: (o) => { Object.assign(s.__opts, o || {}) },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({ ...s.__opts }),
      moveToPane: () => {}, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      barsInLogicalRange: () => null, priceFormatter: () => ({ format: (p) => String(p) }),
    }
    T.series.push(s)
    return s
  }
  const timeScale = new Proxy({
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
    getVisibleRange: () => null, setVisibleRange: () => {}, scrollToPosition: () => {}, scrollPosition: () => 0,
    timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0,
    coordinateToLogical: () => T.logical,
    options: () => ({}), width: () => 600, height: () => 40, barSpacing: () => 6,
  }, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : () => undefined) })
  const chart = {
    addSeries: (ctor, options) => makeSeries(ctor, options),
    addCustomSeries: (_impl, options) => makeSeries('custom', options),
    removeSeries: (s) => { const i = T.series.indexOf(s); if (i >= 0) T.series.splice(i, 1) },
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    paneSize: () => ({ width: 600, height: 300 }),
    subscribeCrosshairMove: (fn) => { T.cross.push(fn) },
    unsubscribeCrosshairMove: (fn) => { const i = T.cross.indexOf(fn); if (i >= 0) T.cross.splice(i, 1) },
    subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, setHeight: () => {}, getHTMLElement: () => document.createElement('div'), priceScale: () => ({ applyOptions: () => {}, width: () => 0 }) }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: (el) => { T.containers.push(el); return chart },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: 'CandlestickSeries', HistogramSeries: 'HistogramSeries', LineSeries: 'LineSeries',
    AreaSeries: 'AreaSeries', BaselineSeries: 'BaselineSeries', BarSeries: 'BarSeries',
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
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
// the Journal's overlay (the member's own trades on the chart): what it returns is this file's to say
vi.mock('../pages/journal-2-0/hooks/useJ2ChartMarkers', () => ({ default: () => T.j2 }))
// the door: the real module, with the one call this feature makes recorded instead of dispatched
// (and a report panel is mounted on the page, as it is on every page of the app shell, unless a test says otherwise)
vi.mock('./feedbackDoor', async (importOriginal) => ({
  ...(await importOriginal()), openReport: (...a) => T.openReport(...a), feedbackMenuMounted: () => T.noHost !== true,
}))
// the REAL picker and builder, recorded (and made to throw for M8)
vi.mock('./chart/barReport', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    pickReportBar: (a) => { T.picks.push(a); if (T.throwOn === 'pick') throw new Error('the picker failed'); return real.pickReportBar(a) },
    chartReportItem: (a) => { T.items.push(a); if (T.throwOn === 'item') throw new Error('the builder failed'); return real.chartReportItem(a) },
  }
})

HTMLCanvasElement.prototype.getContext = function getContext() {
  const ctx = { canvas: null, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: () => {} }), getImageData: () => ({ data: [] }) }
  for (const m of ['clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'stroke', 'fill', 'save', 'restore', 'setLineDash', 'translate', 'scale', 'rotate', 'setTransform', 'quadraticCurveTo', 'bezierCurveTo', 'ellipse', 'rect', 'clip', 'drawImage', 'putImageData']) ctx[m] = () => {}
  return ctx
}

// the render window off: the app then holds the library's own series, the ones this stand-in records
beforeEach(() => {
  cleanup()
  T.reset()
  localStorage.setItem('uct.renderwindow.off', '1')
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.restoreAllMocks(); localStorage.removeItem('uct.renderwindow.off') })

const { default: StockChart } = await import('./StockChart')
const { toChartTime } = await import('./chart/barTime')

const BARS = bars200.bars                    // 200 daily rows, 2025-01-02 to 2025-10-08
const JUL31 = 150                            // { t: '2025-07-31', o: 103.96, h: 104.48, l: 103.67, c: 103.82, v: 1711362 }
const FIVES = intraday5m.bars                // five-minute rows, seconds; row 100 starts 2025-10-31 16:20 UTC (12:20 in New York)

const chartEl = (props = {}) => <StockChart sym="AAPL" tf="D" barsOverride={BARS} {...props} />
const mount = (props) => render(chartEl(props))
const el = () => T.containers.at(-1)
/** The crosshair is over this row: every series answers with it, as the library's event does for the price series. */
const pointAt = (row, { line = false, intraday = false } = {}) => act(() => {
  const time = intraday ? toChartTime(row.t) : row.t
  const item = line ? { time, value: row.c } : { time, open: row.o, high: row.h, low: row.l, close: row.c }
  const param = { time, point: { x: 100, y: 100 }, logical: 0, seriesData: new Map(T.series.map((s) => [s, item])) }
  for (const fn of [...T.cross]) fn(param)
})
/** The finger lifts (or the mouse leaves): the crosshair is over nothing. */
const lift = () => act(() => { for (const fn of [...T.cross]) fn({ time: undefined, point: undefined, seriesData: new Map() }) })
const rightClick = () => act(() => { fireEvent.contextMenu(el(), { clientX: 120, clientY: 50 }) })
const pressDoor = (view, sym = 'AAPL') => {
  const door = view.container.querySelector(`button[aria-label="More actions for ${sym} chart"]`)
  expect(door, 'the chart has no "..." door').toBeTruthy()
  act(() => { fireEvent.click(door) })
}
/** Press the row and read what the report panel was opened with. */
const sent = (row) => {
  T.openReport.mockClear()
  row.onSelect()
  expect(T.openReport).toHaveBeenCalledTimes(1)
  expect(T.openReport.mock.calls[0]).toHaveLength(1)
  return T.openReport.mock.calls[0][0]
}
const rowOf = (spy) => {
  expect(spy, 'the menu did not open').toHaveBeenCalledTimes(1)
  return spy.mock.calls[0][0].reportItem
}

describe('M1 a right click hands the row to the host menu', () => {
  it('onBarContextMenu gets reportItem: an id, the label naming the bar, and a press that opens the report panel', () => {
    const onBar = vi.fn()
    mount({ onBarContextMenu: onBar, forceExtendedHours: false })
    pointAt(BARS[JUL31])
    rightClick()
    const row = rowOf(onBar)
    expect(Object.keys(row).sort()).toEqual(['id', 'label', 'onSelect'])
    expect(row.id).toBe('report-bar')
    expect(row.label).toBe('Report this bar (Jul 31, 2025)')
    expect(T.openReport, 'building the row must not open anything').not.toHaveBeenCalled()
    expect(sent(row)).toEqual({
      kind: 'problem',
      returnTo: el(),
      context: {
        symbol: 'AAPL', timeframe: 'D',
        bar: { v: 1, sym: 'AAPL', tf: 'D', start: '2025-07-31', o: 103.96, h: 104.48, l: 103.67, c: 103.82, vol: 1711362,
          forming: false, ha: false, ext: false, style: 'candles', pick: 'pointed' },
      },
    })
  })

  it('the row is built once for each opening, from the chart as it stands: style, Heikin-Ashi, extended hours, the server clock', () => {
    const onBar = vi.fn()
    mount({ onBarContextMenu: onBar, forceExtendedHours: true, settingsOverride: { chartType: 'hollow', heikinAshi: true } })
    pointAt(BARS[JUL31])
    const before = Date.now() / 1000
    rightClick()
    expect(T.picks).toHaveLength(1)
    expect(T.items).toHaveLength(1)
    expect(T.picks[0].door).toBe(false)
    expect(T.items[0].returnTo).toBe(el())
    expect(Array.isArray(T.items[0].volBars) && T.items[0].volBars.length).toBe(BARS.length)
    expect(Math.abs(T.items[0].nowSec - before)).toBeLessThan(120)
    const bar = sent(rowOf(onBar)).context.bar
    expect([bar.style, bar.ha, bar.ext]).toEqual(['hollow', true, true])
  })

  it('an intraday chart: the start is the UTC second, the label the New York time, the volume the row that starts there', () => {
    const onBar = vi.fn()
    render(<StockChart sym="NVDA" tf="5" barsOverride={FIVES} forceExtendedHours onBarContextMenu={onBar} />)
    pointAt(FIVES[100], { intraday: true })
    rightClick()
    const row = rowOf(onBar)
    expect(row.label).toBe('Report this bar (Oct 31, 2025 12:20 ET)')
    expect(sent(row).context).toEqual({
      symbol: 'NVDA', timeframe: '5',
      bar: { v: 1, sym: 'NVDA', tf: '5', start: '2025-10-31T16:20:00Z', o: 101.72, h: 101.93, l: 101.63, c: 101.85, vol: 141460,
        forming: false, ha: false, ext: true, style: 'candles', pick: 'pointed' },
    })
  })
})

describe('M2 with no host menu, the app-root menu gets the row on the event', () => {
  it('the uct:chart-contextmenu detail carries the row as the LAST row of its view group', () => {
    const seen = []
    const onEvt = (e) => seen.push(e.detail)
    window.addEventListener('uct:chart-contextmenu', onEvt)
    try {
      mount()
      pointAt(BARS[JUL31])
      rightClick()
    } finally { window.removeEventListener('uct:chart-contextmenu', onEvt) }
    expect(seen).toHaveLength(1)
    expect(seen[0].sym).toBe('AAPL')
    expect(seen[0]).not.toHaveProperty('reportItem')
    const views = seen[0].sections.filter((s) => s.id === 'view')
    expect(views).toHaveLength(1)
    expect(seen[0].sections.at(-1)).toBe(views[0])
    expect(views[0].items.length, 'NON-VACUITY: the view group has its own rows above it').toBeGreaterThan(1)
    const row = views[0].items.at(-1)
    expect(seen[0].sections.flatMap((s) => s.items).filter((i) => i.id === 'report-bar')).toEqual([row])
    expect(row.id).toBe('report-bar')
    expect(row.label).toBe('Report this bar (Jul 31, 2025)')
    const got = sent(row)
    expect(got.returnTo).toBe(seen[0].opener)
    expect(got.context.bar).toMatchObject({ sym: 'AAPL', tf: 'D', start: '2025-07-31', c: 103.82, pick: 'pointed' })
  })
})

describe('M3 no crosshair yet: the bar at the pointer', () => {
  it('the drawn bar at the pointer index (rounded); right of the last bar, the nearest one to its left', () => {
    const onBar = vi.fn()
    mount({ onBarContextMenu: onBar })
    T.logical = JUL31 + 0.4
    rightClick()
    expect(T.picks[0]).toMatchObject({ hovered: null, door: false, logical: JUL31 + 0.4 })
    expect(T.picks[0].fallback).toBe(BARS[JUL31])
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: '2025-07-31', c: 103.82, vol: 1711362, pick: 'pointed' })

    onBar.mockClear()
    T.logical = BARS.length + 40
    rightClick()
    const row = rowOf(onBar)
    expect(row.label).toBe('Report this bar (Oct 8, 2025)')
    expect(sent(row).context.bar).toMatchObject({ start: '2025-10-08', c: 114.26, pick: 'nearest' })
  })
})

describe('M4 the "..." door after a hold', () => {
  it('the bar held on, then let go of: that bar, pick held, its time in the label', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    lift()
    pressDoor(view)
    expect(T.picks[0].door).toBe(true)
    expect(T.picks[0].hovered).toBeNull()
    const row = rowOf(onBar)
    expect(row.label).toBe('Report this bar (Jul 31, 2025)')
    expect(sent(row).context.bar).toMatchObject({ start: '2025-07-31', o: 103.96, h: 104.48, l: 103.67, c: 103.82, vol: 1711362, pick: 'held' })
  })

  it('the last bar pointed at is the one remembered', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    pointAt(BARS[10])
    lift()
    pressDoor(view)
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: BARS[10].t, c: BARS[10].c, pick: 'held' })
  })

  it('a right click after the same hold is NOT the held bar: the hold is the door\'s', () => {
    const onBar = vi.fn()
    mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    lift()
    T.logical = 20
    rightClick()
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: BARS[20].t, pick: 'pointed' })
  })

  it('the hold is remembered from when the bar was pointed at: 31 seconds later the door reports the newest bar', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    const t0 = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0)
    pointAt(BARS[JUL31])
    lift()
    clock.mockReturnValue(t0 + 29000)
    pressDoor(view)
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: '2025-07-31', pick: 'held' })
    onBar.mockClear()
    clock.mockReturnValue(t0 + 31000)
    pressDoor(view)
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: '2025-10-08', pick: 'newest' })
  })
})

describe('M5 the "..." door with nothing held', () => {
  it('the newest drawn bar, not the bar the menu itself opened on', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pressDoor(view)
    // the door opens the menu at the pane's corner: the menu's own bar is the first row here
    expect(onBar.mock.calls[0][0].bar).toBe(BARS[0])
    const row = rowOf(onBar)
    expect(row.label).toBe('Report this bar (Oct 8, 2025)')
    expect(sent(row).context.bar).toMatchObject({ start: '2025-10-08', o: 114.73, h: 115.09, l: 114.06, c: 114.26, vol: 2644329, pick: 'newest' })
  })
})

describe('M6 a symbol or timeframe change forgets the held bar', () => {
  it('another symbol: the door reports the newest bar of the new chart', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    lift()
    view.rerender(chartEl({ onBarContextMenu: onBar, sym: 'MSFT' }))
    pressDoor(view, 'MSFT')
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ sym: 'MSFT', start: '2025-10-08', pick: 'newest' })
  })

  it('another timeframe: the same', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    lift()
    view.rerender(chartEl({ onBarContextMenu: onBar, tf: 'W' }))
    pressDoor(view)
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ sym: 'AAPL', tf: 'W', start: '2025-10-08', pick: 'newest' })
  })

  it('CONTROL a re-render that changes neither keeps it', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    lift()
    view.rerender(chartEl({ onBarContextMenu: onBar, height: 500 }))
    pressDoor(view)
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: '2025-07-31', pick: 'held' })
  })
})

describe('M7 a Study chart has no row', () => {
  it('the menu opens, with reportItem null, and the builder is never called', () => {
    const onBar = vi.fn()
    mount({ onBarContextMenu: onBar, studyMode: true })
    pointAt(BARS[JUL31])
    rightClick()
    expect(onBar).toHaveBeenCalledTimes(1)
    expect(onBar.mock.calls[0][0].bar).toBeTruthy()
    expect(onBar.mock.calls[0][0].reportItem).toBeNull()
    expect(T.picks).toHaveLength(0)
    expect(T.items).toHaveLength(0)
  })

  it('leaving Study mode on the same chart brings the row back (the menu is rebuilt)', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar, studyMode: true })
    view.rerender(chartEl({ onBarContextMenu: onBar, studyMode: false }))
    pointAt(BARS[JUL31])
    rightClick()
    expect(rowOf(onBar).label).toBe('Report this bar (Jul 31, 2025)')
  })
})

describe('M8 a failure in the builder never costs the menu', () => {
  for (const where of ['pick', 'item']) {
    it(`the ${where === 'pick' ? 'picker' : 'row builder'} throws: the host menu still opens, without the row`, () => {
      const onBar = vi.fn()
      mount({ onBarContextMenu: onBar })
      pointAt(BARS[JUL31])
      T.throwOn = where
      rightClick()
      expect(onBar).toHaveBeenCalledTimes(1)
      expect(onBar.mock.calls[0][0].bar).toMatchObject({ c: 103.82 })
      expect(onBar.mock.calls[0][0].reportItem).toBeNull()
      expect(Array.isArray(onBar.mock.calls[0][0].sections)).toBe(true)
      // and the next opening has it again
      T.throwOn = null
      onBar.mockClear()
      rightClick()
      expect(rowOf(onBar).id).toBe('report-bar')
    })
  }

  it('the app-root event still goes out when the builder throws', () => {
    const seen = []
    const onEvt = (e) => seen.push(e.detail)
    window.addEventListener('uct:chart-contextmenu', onEvt)
    try {
      mount()
      pointAt(BARS[JUL31])
      T.throwOn = 'item'
      rightClick()
    } finally { window.removeEventListener('uct:chart-contextmenu', onEvt) }
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toHaveProperty('reportItem')
    expect(seen[0].sections.length).toBeGreaterThan(0)
    expect(seen[0].sections.flatMap((s) => s.items).filter((i) => i.id === 'report-bar')).toEqual([])
    expect(seen[0].bar).toBeTruthy()
  })
})

describe('M9 a line chart: the crosshair gives the time and no price', () => {
  it('the held bar is read off the drawn line: the close alone, pick held', () => {
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar, settingsOverride: { chartType: 'line' } })
    pointAt(BARS[JUL31], { line: true })
    lift()
    pressDoor(view)
    const row = rowOf(onBar)
    expect(row.label).toBe('Report this bar (Jul 31, 2025)')
    const bar = sent(row).context.bar
    expect(bar).toMatchObject({ start: '2025-07-31', c: 103.82, vol: 1711362, style: 'line', pick: 'held' })
    expect(['o', 'h', 'l'].filter((k) => k in bar)).toEqual([])
  })
})

describe('M10 a row that could do nothing is not offered', () => {
  it('no report panel on the page (a route outside the app shell): the menu opens with no row', () => {
    T.noHost = true
    const onBar = vi.fn()
    const view = mount({ onBarContextMenu: onBar })
    pointAt(BARS[JUL31])
    rightClick()
    expect(onBar).toHaveBeenCalledTimes(1)
    expect(onBar.mock.calls[0][0].bar).toBeTruthy()
    expect(onBar.mock.calls[0][0].reportItem).toBeNull()
    expect(T.items, 'the builder was asked, and said no').toHaveLength(1)
    // the same chart once a panel is there: the row is back (it is decided as each menu opens)
    T.noHost = false
    onBar.mockClear()
    pressDoor(view)
    expect(rowOf(onBar).label).toBe('Report this bar (Jul 31, 2025)')
  })

  it('a chart whose symbol a report cannot carry (a theme index): no row; an ordinary symbol on the same bars has one', () => {
    const onBar = vi.fn()
    render(<StockChart sym="$IDX:AI" tf="D" barsOverride={BARS} onBarContextMenu={onBar} />)
    pointAt(BARS[JUL31])
    rightClick()
    expect(onBar).toHaveBeenCalledTimes(1)
    expect(onBar.mock.calls[0][0].reportItem).toBeNull()
    expect(T.items).toHaveLength(1)
    expect(T.items[0].sym).toBe('$IDX:AI')
    cleanup()
    const plain = vi.fn()
    render(<StockChart sym="BRK-B" tf="D" barsOverride={BARS} onBarContextMenu={plain} />)
    pointAt(BARS[JUL31])
    rightClick()
    expect(sent(rowOf(plain)).context.bar.sym).toBe('BRK-B')
  })
})

describe('M11 "still forming" is the clock\'s word, at the moment the values were captured', () => {
  const NEWEST = FIVES[FIVES.length - 1]
  const five = (onBar) => render(<StockChart sym="NVDA" tf="5" barsOverride={FIVES} forceExtendedHours onBarContextMenu={onBar} />)

  it('NON-VACUITY: the newest drawn five-minute bar is the last row of the fixture', () => {
    const onBar = vi.fn()
    const view = five(onBar)
    pressDoor(view, 'NVDA')
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: new Date(NEWEST.t * 1000).toISOString().slice(0, 19) + 'Z', pick: 'newest', forming: false })
  })

  it('a bar held on while it formed, reported 20 seconds later when it had ended: forming, as its values are', () => {
    const onBar = vi.fn()
    const view = five(onBar)
    const clock = vi.spyOn(Date, 'now').mockReturnValue((NEWEST.t + 290) * 1000)      // ten seconds before the bar ends
    pointAt(NEWEST, { intraday: true })
    lift()
    clock.mockReturnValue((NEWEST.t + 310) * 1000)                                    // ten seconds after
    pressDoor(view, 'NVDA')
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ pick: 'held', forming: true, c: NEWEST.c })
  })

  it('held on after it had ended: not forming', () => {
    const onBar = vi.fn()
    const view = five(onBar)
    const clock = vi.spyOn(Date, 'now').mockReturnValue((NEWEST.t + 301) * 1000)
    pointAt(NEWEST, { intraday: true })
    lift()
    clock.mockReturnValue((NEWEST.t + 310) * 1000)
    pressDoor(view, 'NVDA')
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ pick: 'held', forming: false })
  })

  it('pointed at as the menu opens: the press is the moment, before the end forming and after it not', () => {
    const onBar = vi.fn()
    five(onBar)
    const clock = vi.spyOn(Date, 'now').mockReturnValue((NEWEST.t + 290) * 1000)
    pointAt(NEWEST, { intraday: true })
    rightClick()
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ pick: 'pointed', forming: true })
    onBar.mockClear()
    clock.mockReturnValue((NEWEST.t + 310) * 1000)
    rightClick()
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ pick: 'pointed', forming: false })
  })

  it('an older bar is never forming, whatever the clock says', () => {
    const onBar = vi.fn()
    five(onBar)
    vi.spyOn(Date, 'now').mockReturnValue((FIVES[100].t + 10) * 1000)
    pointAt(FIVES[100], { intraday: true })
    rightClick()
    expect(sent(rowOf(onBar)).context.bar).toMatchObject({ start: '2025-10-31T16:20:00Z', forming: false })
  })
})

describe('A1 data-report-amounts: the mark a picture of the page reads', () => {
  const label = { time: '2025-07-31', position: 'belowBar', color: '#22c55e', shape: 'arrowUp', text: 'L 100 @ $103.82' }
  const outer = (view) => view.container.querySelector('[data-report-amounts]')
  const plot = (view) => view.container.querySelector('[data-guide="chart.plot"]')

  it('absent with no trade label; there (empty, around the plot) while one is drawn; gone when none is', () => {
    const view = mount()
    expect(plot(view), 'NON-VACUITY: the chart rendered').toBeTruthy()
    expect(outer(view)).toBeNull()

    T.j2 = { markers: [label], priceLines: [] }
    view.rerender(chartEl())
    expect(outer(view)).toBeTruthy()
    expect(outer(view).getAttribute('data-report-amounts')).toBe('')
    expect(outer(view).contains(plot(view))).toBe(true)
    expect(view.container.querySelectorAll('[data-report-amounts]')).toHaveLength(1)

    T.j2 = { markers: [], priceLines: [] }
    view.rerender(chartEl())
    expect(outer(view)).toBeNull()
  })

  it('the Journal overlay\'s price lines alone (an entry or a stop LEVEL, no amount) do not set it', () => {
    T.j2 = { markers: [], priceLines: [{ price: 101.5, color: '#22c55e', title: 'L Entry' }] }
    const view = mount()
    expect(plot(view)).toBeTruthy()
    expect(outer(view)).toBeNull()
  })

  it('markers a host page hands in: a trade marker with a share count sets it, a teaching marker does not', () => {
    const at = { time: '2025-07-31', position: 'belowBar', color: '#22c55e', shape: 'arrowUp' }
    const view = mount({ markers: [{ ...at, text: 'BOUGHT' }, { ...at, text: 'SELL Win' }] })
    expect(plot(view), 'NON-VACUITY: the chart rendered').toBeTruthy()
    expect(outer(view)).toBeNull()
    view.rerender(chartEl({ markers: [{ ...at, text: 'BUY 100' }] }))
    expect(outer(view)).toBeTruthy()
    expect(outer(view).contains(plot(view))).toBe(true)
    view.rerender(chartEl({ markers: [] }))
    expect(outer(view)).toBeNull()
  })

  it('a chart that hides the Journal overlay draws no label, so it carries no mark', () => {
    T.j2 = { markers: [label], priceLines: [] }
    const view = mount({ hideJournalOverlay: true })
    expect(plot(view)).toBeTruthy()
    expect(outer(view)).toBeNull()
    view.rerender(chartEl({ hideJournalOverlay: false }))
    expect(outer(view)).toBeTruthy()
  })
})
