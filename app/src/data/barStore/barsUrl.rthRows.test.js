// (2026-12-09) THE FIRST READ, IN DRAWN ROWS (barsUrl.js rthRowsOf; the server: api/services/bars_rth_window.py). A
// regular-hours chart draws only the regular-session rows of an answer, and `bars=` counts stored rows: the first ask drew
// 390-468 rows, under COVER_ROWS, so every regular-hours first answer was short of the view and the switch waited on the
// lake's depth join. A regular-hours intraday first read now also asks `rth_rows=<the view's need>`.
//   U1 a native regular-hours intraday first read WITH A VIEW'S NEED carries rth_rows = max(COVER_ROWS, need), rounded up
//      onto the ladder; with no need named (a warm, a list, a poll) it is spelled exactly as before (review of #4460, a)
//   U2 a delta, a replay, ETH, D, a custom timeframe and a deep ask carry nothing: their URL is spelled as before
//   U3 the boot's first chart URL is the store tail's at the default view's need (the boot's request is adopted by URL)
//   U4 through the store: the prepare's `need` reaches the request; a plain ensure (a warm, a list) asks no rth_rows
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { barsUrlOf, barsCountOf, rthRowsOf, RTH_ROWS_LADDER } from './barsUrl'
import { barsUrl, barsCountFor } from './network'
import { keyOf } from './types'
import { COVER_ROWS } from './coverRows'
import { FIRST_PAINT_MAX } from '../../utils/barsBackfill'
import { firstChartBarsUrl } from '../../lib/bootChartBars'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const rthOf = (u) => { const m = /[?&]rth_rows=(\d+)(&|$)/.exec(String(u)); return m ? Number(m[1]) : null }

describe('U1 a regular-hours intraday first read asks its rows in drawn rows', () => {
  it('rth_rows is the view\'s need, at least COVER_ROWS', () => {
    for (const tf of ['1', '5', '15', '30', '60']) {
      const bars = barsCountOf({ tf, intraday: true, eth: false })
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars }))).toBe(null)
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars, need: 0 }))).toBe(null)
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars, need: Number.NaN }))).toBe(null)
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars, need: 1 }))).toBe(COVER_ROWS)
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars, need: 900 }))).toBe(1000)
      expect(rthOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars, need: 120 }))).toBe(COVER_ROWS)
    }
    // ...ONTO THE LADDER: pane widths between two rungs share one URL (one edge copy)
    expect(RTH_ROWS_LADDER[0]).toBe(COVER_ROWS)
    const at = (need) => rthOf(barsUrlOf({ sym: 'AAPL', tf: '5', intraday: true, bars: 1152, need }))
    expect([601, 777, 800].map(at)).toEqual([800, 800, 800])
    expect([801, 1000, 1001, 1500, 2000, 9000].map(at)).toEqual([1000, 1000, 1200, 1600, 2000, 2000])
    for (const n of [600, 650, 812, 1234, 1999]) expect(RTH_ROWS_LADDER).toContain(at(n))
    // the param is appended: the old URL is its prefix (a server without it answers `bars`, as before)
    const old = '/api/bars/AAPL?tf=5&bars=1152&session=rth'
    expect(barsUrlOf({ sym: 'AAPL', tf: '5', intraday: true, bars: 1152 })).toBe(old)
    expect(barsUrlOf({ sym: 'AAPL', tf: '5', intraday: true, bars: 1152, need: COVER_ROWS })).toBe(`${old}&rth_rows=${COVER_ROWS}`)
  })
})

describe('U2 every other read is spelled exactly as before', () => {
  it('delta, replay, ETH, D, a custom timeframe, a deep ask: no rth_rows', () => {
    const cases = [
      [{ sym: 'A', tf: '5', intraday: true, bars: 1152, since: 1765000000 }, '/api/bars/A?tf=5&bars=1152&session=rth&since=1765000000'],
      [{ sym: 'A', tf: '5', intraday: true, bars: 1152, toDate: '2026-12-01' }, '/api/bars/A?tf=5&bars=1152&session=rth&to=2026-12-01'],
      [{ sym: 'A', tf: '5', intraday: true, eth: true, bars: 600 }, '/api/bars/A?tf=5&bars=600&session=eth'],
      [{ sym: 'A', tf: 'D', intraday: false, bars: 600 }, '/api/bars/A?tf=D&bars=600'],
      [{ sym: 'A', tf: '120', intraday: true, bars: 900 }, '/api/bars/A?tf=120&bars=900'],
      [{ sym: 'A', tf: '5', intraday: true, bars: FIRST_PAINT_MAX + 1 }, `/api/bars/A?tf=5&bars=${FIRST_PAINT_MAX + 1}&session=rth`],
    ]
    for (const [args, url] of cases) expect(barsUrlOf({ ...args, need: 900 })).toBe(url)
    expect(rthRowsOf({ sess: '&session=rth', bars: 0 })).toBe(0)
  })
  it('the store\'s builder: a window key and a 60m ETH key carry nothing', () => {
    expect(rthOf(barsUrl(keyOf({ sym: 'A', tf: '5', window: { to: Date.UTC(2026, 9, 15, 20) / 1000 } }), { bars: 1152 }))).toBe(null)
    expect(rthOf(barsUrl(keyOf({ sym: 'A', tf: '60', session: 'eth' }), { bars: 600 }))).toBe(null)
    expect(rthOf(barsUrl(keyOf({ sym: 'A', tf: '60', session: 'rth' }), { bars: 1138, rthRows: 700 }))).toBe(800)
  })
})

describe('U3 the boot\'s first chart URL is the store tail\'s, byte for byte', () => {
  it('regular hours and extended, every native intraday timeframe', () => {
    for (const tf of ['1', '5', '15', '30', '60']) {
      for (const ext of [false, true]) {
        const session = ext ? 'eth' : 'rth'
        const key = keyOf({ sym: 'NVDA', tf, session })
        expect(firstChartBarsUrl({ sym: 'NVDA', tf, ext })).toBe(barsUrl(key, { bars: barsCountFor(key, { session }), session, rthRows: COVER_ROWS }))
        expect(rthOf(firstChartBarsUrl({ sym: 'NVDA', tf, ext }))).toBe(ext ? null : COVER_ROWS)
      }
    }
  })
})

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime((OPEN + 3600) * 1000) })
afterEach(() => { vi.useRealTimers() })

function boot() {
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const urls = (sym) => request.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith(`/api/bars/${sym}?`))
  return { store, pf, urls }
}

describe('U4 through the store', () => {
  it('the prepare\'s need reaches the request; a plain ensure asks no rth_rows', async () => {
    const w = boot()
    w.pf.prepareForDisplay('WIDE', '5', { need: 1100 })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.urls('WIDE').length).toBeGreaterThan(0)
    expect(w.urls('WIDE').map(rthOf)).toContain(1200)
    w.store.ensure(keyOf({ sym: 'PLAIN', tf: '5' }))
    await vi.advanceTimersByTimeAsync(50)
    expect(w.urls('PLAIN').length).toBeGreaterThan(0)
    expect(w.urls('PLAIN').map(rthOf)).toEqual(w.urls('PLAIN').map(() => null))
    w.pf.ensure(keyOf({ sym: 'WARM', tf: '5' }), { warm: true, priority: 'idle' })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.urls('WARM').length).toBeGreaterThan(0)
    expect(w.urls('WARM').map(rthOf)).toEqual(w.urls('WARM').map(() => null))
  })
})
