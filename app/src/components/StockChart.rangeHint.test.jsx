// app/src/components/StockChart.rangeHint.test.jsx
//
// (2026-12-28) A RANGE BUTTON THAT CANNOT WIDEN THE VIEW SAYS SO (chart/RangeHint, rangeNav.rangeAlreadyWidest). On an
// intraday chart 1Y and 5Y are both framed as the most the axis can hold, so after 1Y the 5Y press asked for the frame on
// screen and nothing answered the member (the speed rig: "never shown"). The REAL StockChart and range bar on 5-minute
// rows, the library replaced by a time scale that keeps the view it is given.
//   H1 a press that widens the view says nothing; the next, which cannot, says it in the press itself, view untouched;
//   H2 the chart is not rendered for it (a Profiler around the chart counts one commit, the hint's own line);
//   H3 the next press that moves the view takes it away; it goes by itself after RANGE_HINT_MS;
//   H4 the switch off: silent; H5 a daily chart, whose 5Y fits, says nothing on a repeat.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'

const R = vi.hoisted(() => ({ view: null, sets: 0, W: 600, renders: 0, commits: 0 }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = () => {
    let rows = []
    return {
      setData: (d) => { rows = d || [] }, update: () => {}, data: () => rows, applyOptions: () => {}, options: () => ({}),
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }), createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {},
      setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: (i) => rows[i] ?? null, barsInLogicalRange: () => null, subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
  }
  const ts = new Proxy({
    setVisibleLogicalRange: (r) => { R.view = r ? { from: r.from, to: r.to } : null; R.sets++ },
    getVisibleLogicalRange: () => R.view, width: () => R.W, height: () => 28, options: () => ({ minBarSpacing: 0.1, maxBarSpacing: 0 }),
    timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0, coordinateToLogical: () => 0, timeToIndex: () => null, scrollPosition: () => 0,
  }, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then' || p === 'setVisibleLogicalRangeNow') ? undefined : () => undefined) })
  const chart = {
    addSeries: make, addCustomSeries: make, removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ts, paneSize: () => ({ width: R.W, height: 300 }), resize: () => {}, remove: () => {},
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [], setHeight: () => {}, setStretchFactor: () => {}, getStretchFactor: () => 1, paneIndex: () => 0, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }) }],
    takeScreenshot: () => document.createElement('canvas'), chartElement: () => document.createElement('div'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
// StockChart calls `useNeighborFrames` exactly once per render: its count IS the chart's render count
vi.mock('./chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { R.renders += 1; return real.useNeighborFrames(o) } }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const { default: StockChart } = await import('./StockChart')
const { RANGE_HINT_KEY, RANGE_HINT_MS } = await import('./chart/rangeOptions')

/** `n` weekdays up to Fri 2026-11-13, each with `slots` five-minute rows from 14:30Z (or one daily row). */
function rows(n, slots) {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 13))
  for (let k = 0; k < n;) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) {
      const day = []
      for (let s = 0; s < (slots || 1); s++) day.push({ t: slots ? d.getTime() / 1000 + 14.5 * 3600 + s * 300 : d.toISOString().slice(0, 10), o: 50, h: 50.4, l: 49.7, c: 50.2, v: 100 + s })
      out.unshift(...day)
      k++
    }
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
const FIVE = rows(150, 78)    // 11,700 rows: seven months, more than a 600 px axis holds
const DAILY = rows(1600, 0)
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const hint = () => document.querySelector('[data-range-hint]')
const press = (label) => act(() => { fireEvent.click(screen.getByText(label)) })

async function mount(tf, bars) {
  vi.stubGlobal('fetch', vi.fn(() => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; r.clone = () => r; return Promise.resolve(r) }))
  render(<Profiler id="chart" onRender={() => { R.commits++ }}><StockChart sym="SYN" tf={tf} barsOverride={bars} showRangeSelector /></Profiler>)
  for (let i = 0; i < 200 && !screen.queryByText('5Y'); i++) await wait(25)
  expect(screen.queryByText('5Y'), 'the range bar is up').not.toBeNull()
  await wait(400)
}

beforeEach(() => { localStorage.clear(); R.view = null; R.sets = 0 })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a range press that cannot widen the view', () => {
  it('H1-H3 says so in the press, with the view as it was and no render of the chart; the next press that moves takes it away', async () => {
    await mount('5', FIVE)
    press('1Y')
    const widest = { ...R.view }
    expect(widest.to - widest.from).toBeGreaterThan(5000)             // (non-vacuity: the axis is full)
    expect(hint()).toBeNull()                                          // it widened the view: nothing to say
    await wait(400)
    const sets = R.sets, renders = R.renders, commits = R.commits
    press('5Y')
    expect(hint()?.textContent).toBe('Widest view on 5m. For 5Y, use a longer timeframe.')
    expect(hint().getAttribute('role')).toBe('status')
    expect(R.view).toEqual(widest)
    expect(R.sets).toBe(sets + 1)                                      // (the press still asks its frame, as before)
    expect(R.renders).toBe(renders)                                    // the chart was not rendered for it
    expect(R.commits).toBe(commits + 1)                                // one commit: the line itself
    // a press that moves the view takes it away at once
    press('3M')
    expect(R.view.to - R.view.from).toBeLessThan(widest.to - widest.from - 100)
    expect(hint()).toBeNull()
    // back to the widest (moves: silent), again (cannot): said, then gone by itself
    press('6M'); expect(hint()).toBeNull()
    press('1Y'); expect(hint()?.getAttribute('data-range-hint')).toBe('1Y')
    await wait(RANGE_HINT_MS + 150)
    expect(hint()).toBeNull()
  }, 90_000)

  it('H4 the switch off: the press is silent, as before', async () => {
    localStorage.setItem(RANGE_HINT_KEY, '0')
    await mount('5', FIVE)
    press('1Y'); press('5Y')
    expect(hint()).toBeNull()
  }, 90_000)

  it('H5 a daily chart, whose five years fit its axis, says nothing on a repeated press', async () => {
    await mount('D', DAILY)
    press('5Y')
    const v = { ...R.view }
    expect(v.to - v.from).toBeGreaterThan(1000)
    press('5Y')
    expect(R.view).toEqual(v)
    expect(hint()).toBeNull()
  }, 90_000)
})
