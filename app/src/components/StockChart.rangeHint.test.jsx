// app/src/components/StockChart.rangeHint.test.jsx
//
// (2026-12-28) A RANGE BUTTON THAT CANNOT WIDEN THE VIEW SAYS SO (chart/RangeHint, rangeNav.rangeAlreadyWidest). On an
// intraday chart 1Y and 5Y are both framed as the most the axis can hold, so after 1Y the 5Y press asked for the frame on
// screen and nothing answered the member (the speed rig: "never shown"). The REAL StockChart and range bar on 5-minute
// rows, the library replaced by a time scale that keeps the view it is given.
//   H1 a press that widens the view says nothing; the next, which cannot, says it in the press itself, view untouched;
//   H2 the chart is not rendered for it (a Profiler around the chart counts one commit, the hint's own line);
//   H3 the next press that moves the view takes it away; it goes by itself after RANGE_HINT_MS;
//   H4 the switch off: silent; H5 a daily chart, whose 5Y fits, says nothing on a repeat;
//   H6 another ticker on the same timeframe takes it away in that very render.
// ⛔ (review of #6660) NEVER ON A CHART THAT CAN STILL WIDEN, on the real bar store:
//   S1 a 5m chart just after a ticker click (1,092 rows held, its older window still coming): 1Y then 5Y frame the same rows
//      and the press is silent; the window lands, and the same button widens the view;
//   S2 the same rows, the history proved whole and drawn: it is the widest, and says so;
//   S3 proved whole, but the chart has not drawn all the store holds yet: silent.
// AND THE PRESS'S CALL (StockChart setRangeNow, #6581):
//   N1 a range press and an Origin press on a build that has `setVisibleLogicalRangeNow` ask it once and never the queued
//      call; N2 on a library without it they ask the queued one.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const R = vi.hoisted(() => ({ view: null, queued: 0, now: 0, hasNow: true, W: 600, renders: 0, commits: 0, rows: 0, whole: false, peek: null, held: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = () => {
    let rows = []
    return {
      setData: (d) => { rows = d || []; R.rows = Math.max(R.rows, rows.length) }, update: () => {}, data: () => rows, applyOptions: () => {}, options: () => ({}),
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }), createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {},
      setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: (i) => rows[i] ?? null, barsInLogicalRange: () => null, subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
  }
  const ts = new Proxy({
    setVisibleLogicalRange: (r) => { R.view = r ? { from: r.from, to: r.to } : null; R.queued++ },
    getVisibleLogicalRange: () => R.view, width: () => R.W, height: () => 28, options: () => ({ minBarSpacing: 0.1, maxBarSpacing: 0 }),
    timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0, coordinateToLogical: () => 0, timeToIndex: () => null, scrollPosition: () => 0,
  }, { get: (t, p) => {
    // (the build's library edit: there, or not there at all, as on the shipped library)
    if (p === 'setVisibleLogicalRangeNow') return R.hasNow ? (r) => { R.view = { from: r.from, to: r.to }; R.now++ } : undefined
    return p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : () => undefined
  } })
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

const EST_FROM = Date.UTC(2026, 10, 1)
/** `n` weekdays up to Fri 2026-11-13, each with `slots` five-minute rows from 09:30 New York (or one daily row). */
function rows(n, slots) {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 13))
  for (let k = 0; k < n;) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) {
      const day = []
      for (let s = 0; s < (slots || 1); s++) day.push({ t: slots ? d.getTime() / 1000 + (d < EST_FROM ? 13.5 : 14.5) * 3600 + s * 300 : d.toISOString().slice(0, 10), o: 50, h: 50.4, l: 49.7, c: 50.2, v: 100 + s })
      out.unshift(...day)
      k++
    }
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
const FIVE = rows(150, 78)    // 11,700 rows: seven months, more than a 600 px axis holds
const DAILY = rows(1600, 0)
const SHORT = FIVE.slice(-14 * 78)   // 1,092 rows: what a 5m chart holds a moment after a ticker click
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const hint = () => document.querySelector('[data-range-hint]')
const press = (label) => act(() => { fireEvent.click(screen.getByText(label)) })

async function mount(tf, bars) {
  vi.stubGlobal('fetch', vi.fn(() => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; r.clone = () => r; return Promise.resolve(r) }))
  const tree = (sym) => <Profiler id="chart" onRender={() => { R.commits++ }}><StockChart sym={sym} tf={tf} barsOverride={bars} showRangeSelector /></Profiler>
  const r = render(tree('SYN'))
  const view = { toTicker: (sym) => act(() => { r.rerender(tree(sym)) }) }
  for (let i = 0; i < 200 && !screen.queryByText('5Y'); i++) await wait(25)
  expect(screen.queryByText('5Y'), 'the range bar is up').not.toBeNull()
  await wait(400)
  return view
}
const sets = () => R.queued + R.now

beforeEach(() => { localStorage.clear(); Object.assign(R, { view: null, queued: 0, now: 0, hasNow: true, rows: 0, whole: false, peek: null, held: [] }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a range press that cannot widen the view', () => {
  it('H1-H3 says so in the press, with the view as it was and no render of the chart; the next press that moves takes it away', async () => {
    await mount('5', FIVE)
    press('1Y')
    const widest = { ...R.view }
    expect(widest.to - widest.from).toBeGreaterThan(5000)             // (non-vacuity: the axis is full)
    expect(hint()).toBeNull()                                          // it widened the view: nothing to say
    await wait(400)
    const asked = sets(), renders = R.renders, commits = R.commits
    press('5Y')
    expect(hint()?.textContent).toBe('Widest 5m view. Use a longer timeframe.')
    expect(hint().getAttribute('role')).toBe('status')
    expect(R.view).toEqual(widest)
    expect(sets()).toBe(asked + 1)                                     // (the press still asks its frame, as before)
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

  it('H6 another ticker on the same timeframe takes it away in that render', async () => {
    const chart = await mount('5', FIVE)
    press('1Y'); press('5Y')
    expect(hint()).not.toBeNull()
    chart.toTicker('SYM2')
    expect(hint()).toBeNull()
  }, 90_000)
})

describe('a chart whose older rows may still come (real bar store)', () => {
  // the store's own proofs are the test's to give (`R.whole`), and the rows it holds apart from those drawn (`R.peek`)
  async function mountStore() {
    localStorage.setItem('barspack.version', '2026-11-13'); localStorage.setItem('uct.barsHistory.enabled', '1')
    vi.doMock('../data/barStore/prefetch', async (orig) => {
      const real = await orig()
      return { ...real, historyComplete: (...x) => R.whole || real.historyComplete(...x), peekBars: (...x) => R.peek || real.peekBars(...x) }
    })
    vi.stubGlobal('fetch', vi.fn((url) => {
      const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
      const u = String(url)
      if (!/\/api\/bars\/SYN\?tf=5(&|$)/.test(u)) return Promise.resolve(ok({}))
      if (/[?&]to=/.test(u)) return new Promise(() => {})   // (the older window: on its way)
      return Promise.resolve(ok({ ticker: 'SYN', tf: '5', bars: SHORT }))
    }))
    const M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default }))
    expect(M.__barStore).toBe(true)
    render(<M.StockChart sym="SYN" tf="5" backgroundWarm={false} showRangeSelector forceExtendedHours={false} />)
    for (let i = 0; i < 300 && !screen.queryByText('5Y'); i++) await wait(25)
    expect(screen.queryByText('5Y'), 'the range bar is up').not.toBeNull()
    await wait(300)
    expect(R.rows, 'NON-VACUITY: the first rows only').toBeLessThan(1200)
  }
  const wide = () => R.view.to - R.view.from

  it('S1 1Y then 5Y a moment after a ticker click: silent, and the window that lands does widen it', async () => {
    localStorage.setItem('uct.chart.rangeAsked', '0')   // (build 2 waits for the rows instead of drawing short: the rule is this line's all the same)
    await mountStore()
    press('1Y')
    const short = wide()
    expect(short, 'NON-VACUITY: the rows held fill the plot').toBeLessThan(1300)
    press('5Y')
    expect(wide(), 'NON-VACUITY: the second press moved nothing').toBeCloseTo(short, 6)
    expect(hint(), 'said the widest view of a chart that can still widen').toBeNull()
    // the backfill's window lands (its own action on the store the chart draws from)
    const { getBarStore } = await import('../data/barStore')
    const { registry } = getBarStore()
    const held = () => registry.peek('SYN_5')?.bars?.length || 0
    expect(held(), 'NON-VACUITY: the chart draws from this key').toBe(SHORT.length)
    await act(async () => {
      registry.dispatch('SYN_5', { type: 'scroll-back', key: 'SYN_5', gen: registry.getSnapshot('SYN_5').gen, server: true,
        payload: { ticker: 'SYN', tf: '5', bars: FIVE.slice(0, FIVE.length - SHORT.length).slice(-6000) } })
    })
    expect(held(), 'NON-VACUITY: the older window landed').toBeGreaterThan(5000)
    await wait(300)
    press('5Y')
    expect(wide(), 'the same button now widens the view').toBeGreaterThan(4 * short)
    expect(hint()).toBeNull()
    press('1Y')                                                       // (the axis is full now)
    expect(hint()).not.toBeNull()
  }, 90_000)

  it('S2 the same rows, the history proved whole and all of it drawn: the widest, and it says so', async () => {
    await mountStore()
    R.whole = true
    press('1Y')
    expect(hint()).toBeNull()
    press('5Y')
    expect(hint()?.textContent).toBe('Widest 5m view. Use a longer timeframe.')
  }, 90_000)

  it('S3 proved whole, but the store holds rows this chart has not drawn yet: silent', async () => {
    await mountStore()
    R.whole = true
    R.peek = FIVE
    press('1Y'); press('5Y')
    expect(hint()).toBeNull()
  }, 90_000)
})

describe('the call a press frames with (setRangeNow)', () => {
  // the counts of one press, read before any later frame or effect
  const during = (label) => { const q = R.queued, n = R.now; press(label); return { now: R.now - n, queued: R.queued - q } }
  it('N1 a build that applies a range in the call: asked once by a range press and by Origin, the queued call never', async () => {
    await mount('D', DAILY)
    expect(during('1Y')).toEqual({ now: 1, queued: 0 })
    expect(during('Origin')).toEqual({ now: 1, queued: 0 })
    expect(R.view.from + R.view.to).toBeCloseTo(0, 6)                  // (Origin: bar 0 at the centre)
  }, 90_000)
  it('N2 a library without it: the queued call, once', async () => {
    R.hasNow = false
    await mount('D', DAILY)
    expect(during('1Y')).toEqual({ now: 0, queued: 1 })
    expect(during('Origin')).toEqual({ now: 0, queued: 1 })
  }, 90_000)
})
