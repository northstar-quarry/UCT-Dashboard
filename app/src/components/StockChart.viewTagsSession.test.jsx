// app/src/components/StockChart.viewTagsSession.test.jsx
//
// ⭐ (2026-12-27, #6577 round 5) THE PRE/POST TAGS OF A VIEW THE APP MOVES. StockChart.viewTagsOnePaint.test.jsx pins the
// candle, average and volume tags; its harness has no live session, so the Pre/Post price lines and the narrow plot's DOM
// "Post" word were unrailed. Here: post-market with an ext print (the session mocks of StockChart.sessionExtChip.test), a
// NARROW plot (the DOM chip, not the line's title), and the library replaced by one that applies a view only in its next
// frame (`paint()`), as the real one does.
//   S1 an asked view that puts the newest bar off screen removes the Pre/Post line BEFORE the library's frame, and the
//      view asked back puts it back before the frame (the asked path renders nothing: the lines are set on the library);
//   S2 (review R4 F2) the narrow chip hidden by a view that left comes back when the view returns inside the owed window
//      (the state never changed, so the chip never remounted and its loop rewrites `display` only when its place moves);
//   S3 (review R4 F3) a render inside the owed window (the state still off, the ref back on) re-runs the session-tag
//      effect, which reads the ref: the line stays;
//   S4 (2027-01-02) a price series made anew (another chart type, another canvas look) carries the Post line at once and no price of its
//      own beside it: one price on the axis, not none and not two. Mutation proof: updateChart without `_applySessionTagsRef` -> red;
//   S5 CONTROL (2027-01-02) another ticker and another chart type at once: the old ticker's price is never placed on the new series. (In this rig a
//      ticker's candles come a commit after its name, so the guard in updateChart is not what keeps it away here.)
import { describe, it, expect, vi } from 'vitest'
import { render, act, cleanup, screen } from '@testing-library/react'

const R = vi.hoisted(() => ({ series: [], ts: null, plotW: 380 }))
const EXT = '#f5a623'
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (def) => {
    const rec = { type: def?.type ?? null, rows: [], lines: new Set(), ever: [] }
    R.series.push(rec)
    const s = {
      setData: (rows) => { rec.rows = rows || [] }, update: (b) => { if (b) rec.rows = [...rec.rows.filter((x) => x.time !== b.time), b] },
      data: () => rec.rows, applyOptions: (o) => { if (o && 'lastValueVisible' in o) rec.tag = o.lastValueVisible },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: (opts) => { const o = { ...opts }; const l = { options: () => o, applyOptions: (p) => Object.assign(o, p) }; rec.lines.add(l); rec.ever.push({ ...opts }); return l },
      removePriceLine: (l) => { rec.lines.delete(l) },
      setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 120, coordinateToPrice: () => 0, options: () => ({}),
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => Number(x).toFixed(2) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: (i) => rec.rows[i] ?? null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    return s
  }
  const handlers = new Set()
  const ts = {
    applied: null, pending: null,
    paint() {
      if (!ts.pending) return
      ts.applied = ts.pending; ts.pending = null
      for (const h of [...handlers]) h(ts.applied)
    },
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => { ts.pending = r ? { from: r.from, to: r.to } : null },
    getVisibleLogicalRange: () => ts.applied,
    setVisibleRange: () => {}, scrollToPosition: () => {}, scrollPosition: () => 0,
    subscribeVisibleLogicalRangeChange: (h) => { handlers.add(h) },
    unsubscribeVisibleLogicalRangeChange: (h) => { handlers.delete(h) },
    timeToCoordinate: () => 0, coordinateToTime: () => null,
    timeToIndex: (t) => { const c = R.series[0]?.rows || []; const i = c.findIndex((b) => b.time === t); return i < 0 ? null : i },
    resetTimeScale: () => {}, options: () => ({}), width: () => R.plotW, logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
  }
  R.ts = ts
  const chart = {
    addSeries: (def) => make(def), addCandlestickSeries: () => make({ type: 'Candlestick' }), addHistogramSeries: () => make({ type: 'Histogram' }),
    addLineSeries: () => make({ type: 'Line' }), addAreaSeries: () => make({ type: 'Area' }), addBarSeries: () => make({ type: 'Bar' }),
    removeSeries: () => {}, applyOptions: () => {}, priceScale: (id) => ({ applyOptions: () => {}, width: () => (id === 'left' ? 0 : 58) }),
    timeScale: () => ts,
    paneSize: () => ({ width: R.plotW, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [], setHeight: () => {}, setStretchFactor: () => {}, getStretchFactor: () => 1, paneIndex: () => 0 }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
// the render-window facade the chart speaks through: its time scale is the one StockChart asks
vi.mock('./chart/windowedChart', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, createWindowedChart: (c, o) => { const f = real.createWindowedChart(c, o); R.facadeTs = f.timeScale(); return f } }
})
const facadeTs = () => R.facadeTs
// post-market, with a live extended-hours print on the symbol (as StockChart.sessionExtChip.test)
vi.mock('../utils/extSession', () => ({
  getExtSession: () => ({ session: 'post', anchorDate: '2026-09-10' }),
  getExtSessionCached: () => ({ session: 'post', anchorDate: '2026-09-10' }),
  anchorNoonSec: () => 0,
  lastAnchorIdx: () => -1,
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: { AAPL: { price: 100, ext_session: 'post', ext_price: 101.25 } }, status: 'idle' }),
}))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const bars = Array.from({ length: 40 }, (_, i) => ({ t: 1757500000 + i * 300, o: 100, h: 101, l: 99, c: 100.5, v: 1000 }))
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const extLines = () => R.series.reduce((k, s) => k + [...s.lines].filter((l) => l.options().color === EXT).length, 0)
const PRESENT = { from: 0, to: 42 }
const PAST = { from: -12, to: 12 }

// one press in a task of its own (no event), returning once the asking task's microtasks have run: no act, no frame
async function press(ts, r) {
  await new Promise((res) => setTimeout(() => { ts.setVisibleLogicalRange(r); res() }, 0))
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const { default: StockChart } = await import('./StockChart')

async function mount() {
  R.series.length = 0
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true, status: 200, headers: { get: () => null }, clone() { return this },
    json: () => Promise.resolve(String(url).includes('/api/bars') ? { bars } : {}),
  })))
  const tree = (settings, look, sym = 'AAPL') => <StockChart sym={sym} tf="5" sessionView="regular" settingsOverride={settings} canvasTheme={look} />
  const view = render(tree(undefined))
  await vi.waitFor(() => expect(extLines()).toBeGreaterThan(0), { timeout: 4000 })
  for (let i = 0; i < 4; i++) { act(() => { R.ts.paint() }); await wait(40) }
  return { rerender: (settings, look, sym) => view.rerender(tree(settings, look, sym)) }
}

describe('the Pre/Post tags of a view the app moves (narrow plot, post-market)', () => {
  it('S1 / S2: off screen and back: the Pre/Post line and the narrow chip follow the asked view before the frame', async () => {
    await mount()
    const ts = facadeTs()
    act(() => { ts.setVisibleLogicalRange(PRESENT) })
    act(() => { R.ts.paint() })
    await wait(60)
    expect(extLines()).toBeGreaterThan(0)                          // (non-vacuity: the Post line is on at the present)
    const chip = await screen.findByTestId('session-ext-chip', {}, { timeout: 4000 })
    await vi.waitFor(() => expect(chip.style.display).toBe('block'), { timeout: 4000 })
    // S1: off screen, asked, not yet drawn: the line already gone, the chip hidden
    await press(ts, PAST)
    expect(R.ts.pending).not.toBe(null)
    expect(extLines()).toBe(0)
    expect(chip.style.display).toBe('none')
    // S2: back inside the owed window (the state never moved): the line back before the frame, the chip shown again
    await press(ts, PRESENT)
    expect(R.ts.pending).not.toBe(null)
    expect(extLines()).toBeGreaterThan(0)
    act(() => { R.ts.paint() })
    await wait(120)
    expect(extLines()).toBeGreaterThan(0)
    expect(screen.getByTestId('session-ext-chip')).toBe(chip)       // (the same element: it never remounted)
    expect(chip.style.display).toBe('block')
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)

  it('S3: a render inside the owed window keeps the Pre/Post line the ref says', async () => {
    const { rerender } = await mount()
    const ts = facadeTs()
    act(() => { ts.setVisibleLogicalRange(PRESENT) })
    act(() => { R.ts.paint() })
    await wait(60)
    expect(extLines()).toBeGreaterThan(0)
    await press(ts, PAST)
    act(() => { R.ts.paint() })
    await wait(120)                                                // (the state lands: off)
    expect(extLines()).toBe(0)
    await press(ts, PRESENT)                                       // back, asked: the ref false, the state (true) owed
    expect(extLines()).toBeGreaterThan(0)
    act(() => { rerender({ textColor: '#123456' }) })              // a render in the window: the session-tag effect re-runs
    expect(extLines()).toBeGreaterThan(0)
    act(() => { R.ts.paint() })
    await wait(120)
    expect(extLines()).toBeGreaterThan(0)
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)
  it.each([['another chart type', { chartType: 'bars' }, undefined, 'Bar'], ['another canvas look', undefined, 'sunrise', 'Candlestick']])('S4: a price series made anew has the Post line and no second price: %s', async (_, settings, look, type) => {
    const { rerender } = await mount()
    const before = R.series.length
    expect(extLines()).toBeGreaterThan(0)
    await act(async () => { rerender(settings, look) })
    await wait(60)
    const made = R.series.slice(before).filter((x) => x.type === type)
    expect(made.length, 'NON-VACUITY: a new price series').toBe(1)
    expect([...made[0].lines].filter((l) => l.options().color === EXT).length).toBe(1)
    expect(made[0].tag).toBe(false)
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)

  it("S5 CONTROL: another ticker and another chart type at once: never the old ticker's price on its axis", async () => {
    const { rerender } = await mount()
    await act(async () => { rerender(undefined, undefined, 'MSFT') })   // (its candles are held from here on; it has no extended-hours print)
    await vi.waitFor(() => expect(extLines()).toBe(0), { timeout: 4000 })
    await wait(300)
    await act(async () => { rerender(undefined, undefined, 'AAPL') })
    await vi.waitFor(() => expect(extLines()).toBeGreaterThan(0), { timeout: 4000 })
    await wait(300)
    const before = R.series.length
    await act(async () => { rerender({ chartType: 'bars' }, undefined, 'MSFT') })
    await wait(60)
    const made = R.series.slice(before).filter((x) => x.type === 'Bar')
    expect([made.length, made[0]?.rows.length > 0], 'NON-VACUITY: a new price series with its candles').toEqual([1, true])
    expect(made[0].ever.filter((o) => o.color === EXT)).toEqual([])
    cleanup()
    vi.unstubAllGlobals()
  }, 90000)
})
