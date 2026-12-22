// THE DATE BOX'S READ-AHEAD OF THE FRONT CHART IS A WAITING CHART'S (2026-12-22). The date sweeps of 12-20/12-21: a typed
// date's window was read ahead as a background warm, so its lake pieces took their turn among the eight background places
// (historyLake/lane.js) beside the primes of the rows around it, each a first read at the edge. ECC 1m at 2016-06-11 sent 8
// pieces 75-180 ms before Enter and the rest one by one as a place came free: 1.8 s, and Go waited on all of it.
//   N1 a warm's window pieces are NOT wanted (CONTROL: the rows beside the front keep their turn), raced or not
//   N2 a warm asked `wanted` has them wanted from its first piece; its rank and race stay a warm's
//   N3 the store facade carries `wanted` from ensure to the read (chart/dateWarm asks through it)
//   N4 lakeEdgeWarmWindows hands the feed only the windows whose read asks the lake
// ...AND ITS ORIGIN ASK LEAVES AS A CHART'S, NOT AS A `&warm=1` (2026-12-22, the date sweeps 12-21/12-22: the server serves a
// warm on its warm lane, never the bars tier; the first ask of a dated window took TTFB p50 267 / p90 991 ms as a warm and
// p50 157 / p90 208 as a chart's ask, and Go waited on it ~150-220 ms after the read-ahead left).
//   N2 the wanted warm's origin ask has no `&warm=1` (CONTROL N1: a warm beside the front keeps it, raced or not)
//   N5 ...on both paths to the origin: no lake path (the plain request), a lake that refuses (the race) (CONTROL: a plain warm)
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { createBarStore } from './index'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

const winKey = (sym, tf, iso) => keyOf({ sym, tf, window: viewWindowOfDate(iso, tf) })
const rows = (n, t0 = 1140000000) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 300, o: 10, h: 11, l: 9, c: 10.5, v: 100 }))
function lakeStub() {
  const asks = []
  return {
    asks,
    windowBars: vi.fn(async (key, o) => { asks.push({ key, o }); return null }),   // (null: the origin answers the read)
    edgeWarmWindows: vi.fn(async (keys) => keys.length),
  }
}
function net(history) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), frame: (fn) => fn() })
  const urls = []
  const request = vi.fn(async (url) => { urls.push(url); return { ticker: 'ABC', tf: '5', bars: rows(1200) } })
  const timers = []
  const network = createNetwork({
    registry, request, history, idle: (fn) => { fn(); return () => {} },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    isHidden: () => false, onVisible: () => () => {},
  })
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((res) => setTimeout(res, 0)) }
  const fire = async (ms) => { const i = timers.findIndex((t) => t.ms === ms); if (i < 0) return false; const [t] = timers.splice(i, 1); t.fn(); await flush(); return true }
  const run = async () => { const t = timers.shift(); t?.fn(); await flush() }
  return { registry, network, urls, flush, fire, run }
}
const K = winKey('ABC', '5', '2006-02-15')

describe('whose the lake pieces of a window warm are', () => {
  it('N1 CONTROL: a warm, and a raced warm (a row beside the front), are nobody\'s yet: not wanted, a row\'s rank', async () => {
    for (const race of [false, true]) {
      const lake = lakeStub()
      const h = net(lake)
      const res = h.network.fetchOnce(K, { priority: 'background', warm: true, ...(race ? { race: true } : {}) })
      await h.flush(); await h.fire(0); await res
      expect(lake.asks.length, `race ${race}`).toBe(1)
      expect(lake.asks[0].o.wanted(), `race ${race}: no chart waits on a warm`).toBe(false)
      expect(lake.asks[0].o.rank()).toBe(2)
      expect(h.urls.length, `race ${race}`).toBe(1)
      expect(h.urls[0], `race ${race}: a row beside the front stays a shed-able warm`).toMatch(/[?&]warm=1(?:&|$)/)
    }
  })
  it('N2 a warm the member is about to go to (`wanted`): its pieces are a waiting chart\'s, and the origin is asked as a chart asks', async () => {
    const lake = lakeStub()
    const h = net(lake)
    const res = h.network.fetchOnce(K, { priority: 'background', warm: true, race: true, wanted: true })
    await h.flush(); await h.fire(0)
    expect((await res).ok).toBe(true)
    expect(lake.asks.length).toBe(1)
    expect(lake.asks[0].key).toBe(K)
    expect(lake.asks[0].o.wanted(), 'asked at once, never among the background places').toBe(true)
    expect(h.urls.length, 'the lake refused: the origin answers, once').toBe(1)
    expect(h.urls[0], 'Go waits on this read: never the server\'s shed-able warm lane').not.toMatch(/[?&]warm=1(?:&|$)/)
    expect(h.urls[0]).toMatch(/[?&]bars=\d+/)
    expect(h.urls[0]).toMatch(/[?&]to=2006-02-15/)
  })
  it('N5 every path to the origin: no lake (the plain request), a lake that refuses (the race) (CONTROL: a plain warm keeps `&warm=1`)', async () => {
    const paths = {
      'no lake': () => null,
      'lake refuses': () => lakeStub(),
    }
    for (const [name, mk] of Object.entries(paths)) {
      for (const wanted of [true, false]) {
        const h = net(mk())
        const res = h.network.fetchOnce(K, { priority: 'background', warm: true, race: true, ...(wanted ? { wanted: true } : {}) })
        await h.flush(); await h.fire(0); await res
        expect(h.urls.length, `${name}, wanted ${wanted}`).toBe(1)
        if (wanted) expect(h.urls[0], `${name}: the front's read-ahead`).not.toMatch(/[?&]warm=1(?:&|$)/)
        else expect(h.urls[0], `${name}: CONTROL, a warm beside the front`).toMatch(/[?&]warm=1(?:&|$)/)
      }
    }
  })
  it('N4 lakeEdgeWarmWindows: only the windows whose read asks the lake reach the feed; none, or no feed, resolves 0', async () => {
    const lake = lakeStub()
    const h = net(lake)
    const a = winKey('ABC', '5', '2006-02-15'), b = winKey('ABC', '5', '2005-02-15')
    const opts = { bars: 7000 }
    expect(await h.network.lakeEdgeWarmWindows([a, keyOf({ sym: 'ABC', tf: '5' }), keyOf({ sym: 'ABC', tf: 'D' }), b], opts)).toBe(2)
    expect(lake.edgeWarmWindows).toHaveBeenCalledTimes(1)
    expect(lake.edgeWarmWindows.mock.calls[0][0]).toEqual([a, b])
    expect(lake.edgeWarmWindows.mock.calls[0][1]).toBe(opts)
    expect(await h.network.lakeEdgeWarmWindows([keyOf({ sym: 'ABC', tf: '5' })])).toBe(0)
    expect(await h.network.lakeEdgeWarmWindows([])).toBe(0)
    expect(await h.network.lakeEdgeWarmWindows(null)).toBe(0)
    expect(lake.edgeWarmWindows).toHaveBeenCalledTimes(1)
    // a window a chart is on whose lake read was refused (the origin's from then on) is not warmed at the edge
    h.network.start(a)
    for (let i = 0; i < 6 && h.network.lakeCarriesWindow(a); i++) await h.run()
    expect(lake.windowBars).toHaveBeenCalledTimes(1)
    expect(h.network.lakeCarriesWindow(a), 'the lake refused this window: its read is the origin\'s').toBe(false)
    expect(await h.network.lakeEdgeWarmWindows([a, b])).toBe(1)
    expect(lake.edgeWarmWindows.mock.calls[1][0]).toEqual([b])
    // a feed that throws, rejects, or has no such method costs nothing
    const bad = net({ windowBars: vi.fn(async () => null), edgeWarmWindows: vi.fn(() => { throw new Error('x') }) })
    expect(await bad.network.lakeEdgeWarmWindows([a])).toBe(0)
    const rej = net({ windowBars: vi.fn(async () => null), edgeWarmWindows: vi.fn(() => Promise.reject(new Error('y'))) })
    expect(await rej.network.lakeEdgeWarmWindows([a])).toBe(0)
    const old = net({ windowBars: vi.fn(async () => null) })
    expect(await old.network.lakeEdgeWarmWindows([a])).toBe(0)
    expect(await net(null).network.lakeEdgeWarmWindows([a])).toBe(0)
  })
})

describe('the store facade carries it (chart/dateWarm asks through the facade)', () => {
  let fakeDb
  beforeAll(() => { fakeDb = installFakeIndexedDB() })
  beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 10, 15, 10)) })
  afterEach(() => { vi.useRealTimers() })
  const store = (lake) => createBarStore({
    request: vi.fn(async () => ({ ticker: 'ABC', tf: '5', bars: rows(1200) })), history: lake,
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  it('N3 ensure({ wanted }) reaches the window read; without it the read-ahead is a row\'s (CONTROL)', async () => {
    for (const wanted of [true, false]) {
      const lake = lakeStub()
      const s = store(lake)
      const p = s.ensure(K, { priority: 'background', warm: true, race: true, ...(wanted ? { wanted: true } : {}) })
      await vi.advanceTimersByTimeAsync(50)
      await p
      expect(lake.asks.length, `wanted ${wanted}`).toBe(1)
      expect(lake.asks[0].o.wanted(), `wanted ${wanted}`).toBe(wanted)
    }
  })
  it('N3 the facade\'s lakeEdgeWarmWindows is the network\'s', async () => {
    const lake = lakeStub()
    const s = store(lake)
    const a = winKey('ABC', '5', '2006-02-15')
    expect(await s.lakeEdgeWarmWindows([a, keyOf({ sym: 'ABC', tf: 'D' })], { bars: 1152 })).toBe(1)
    expect(lake.edgeWarmWindows.mock.calls[0]).toEqual([[a], { bars: 1152 }])
  })
})
