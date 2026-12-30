// A chart at a past date reads the history LAKE, not the origin (zero-network plan PR 1.1, 2026-11-28; owner: charts "in
// 2006"). An intraday chart anchored at a date reads the WINDOW key (`@to=`, chart/viewWindow); its one read asked the
// origin's /api/bars?to= (95-130 ms server-cold, a store miss a vendor replay of seconds) although the lake at the edge holds
// the same bars. Rails:
//   W1  a window inside the lake sends NO /api/bars, and lands as the window's one answer (answered, REST_FULL, 'lake');
//   W2  a window past the lake's newest session asks the origin (`to=`), as do a lake miss, a lake error and a seam that
//       disagrees with bars the page holds;
//   W3  the lake's window equals the origin's `to=` answer (newest N bars at or before 23:59:59 ET of the date), bar for
//       bar, on 20 fixture symbols (timeframes, piece edges, DST, weekends and holidays, a late listing, a short history);
//   W4  no second full draw: the window's bars change ONCE, and nothing (no lake join, no scroll-back, no poll) follows;
//   W5  an abort of one read never rejects another reader of the same index.
// Synthetic prices only. The harness is switchInvariants' `net()`: createNetwork with a mock request and manual timers.
import { describe, it, expect, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, HELD_WINDOW_MAX_AGE_MS } from './network'
import { createHistoryFeed, windowEndOf } from './historyFeed'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'
import { rng } from './__fixtures__/seededSeries'
import { inExtendedSession } from './extendedSession'
import { keepRthBars } from '../../components/chart/barTime'
import { serverPrice } from '../deviceStore/price'

// ── a synthetic market: bars, lake pieces, the origin's `to=` rule ─────────────────────────────────────────────────────
const isoAdd = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10) }
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay()
/** Bars of `tf` minutes for every weekday from `from` to `to` (ISO, inclusive) but `holidays`, 04:00-20:00 ET. */
function makeSeries(seed, tf, from, to, { holidays = [], startPx = 50 } = {}) {
  const r = rng(seed)
  const out = []
  let px = startPx
  for (let d = from; d <= to; d = isoAdd(d, 1)) {
    if (weekday(d) === 0 || weekday(d) === 6 || holidays.includes(d)) continue
    const m0 = etMidnightEpoch(d)
    for (let t = m0 + 4 * 3600; t < m0 + 20 * 3600; t += tf * 60) {
      if (!inExtendedSession(t)) continue   // a half day's 17:00-20:00 (the origin and the store refuse it: extendedSession.js)
      const o = px
      px = Math.max(1, Math.round((px + r.float(-0.3, 0.3)) * 100) / 100)
      // (at the server's grain, as the origin stores every row: `+ 0.05` alone leaves 50.169999999999995, which no
      // /api/bars answer holds and the lake's rows no longer carry: historyFeed.lakeBar)
      out.push({ t, o, h: serverPrice(Math.max(o, px) + 0.05), l: serverPrice(Math.min(o, px) - 0.05), c: px, v: r.int(1, 5000) })
    }
  }
  return out
}
/** The lake's piece of a bar: a month of 1m, a quarter of 5m, a year of 15/30/60m (historyLake/source.js). */
function periodOf(tf, t) {
  const d = new Date((t - 5 * 3600) * 1000).toISOString()   // (an ET-ish calendar is enough to cut pieces)
  const y = d.slice(0, 4), m = Number(d.slice(5, 7))
  if (tf === 1) return `${y}-${String(m).padStart(2, '0')}`
  if (tf === 5) return `${y}Q${Math.ceil(m / 3)}`   // (FORMAT.md's names: `YYYY-MM`, `YYYYQn`, `YYYY`)
  return y
}
/** A fake history source over `market` ({ SYM: { tf: rows } }): loadIndex / loadBars as historyLake/source.js answers them
 *  (whole pieces overlapping [from, to], oldest first; null for an unknown symbol). Counts its reads. */
function fakeSource(market, { through = Infinity, fail = null } = {}) {
  const pieces = {}   // sym -> tf -> period -> rows
  for (const [sym, byTf] of Object.entries(market)) {
    pieces[sym] = {}
    for (const [tf, rows] of Object.entries(byTf)) {
      const by = (pieces[sym][tf] = {})
      for (const b of rows) if (b.t <= through) (by[periodOf(Number(tf), b.t)] ||= []).push(b)
    }
  }
  const index = (sym) => {
    if (!pieces[sym]) return null
    const series = {}
    for (const [tf, by] of Object.entries(pieces[sym])) {
      series[tf] = {}
      for (const [period, rows] of Object.entries(by)) series[tf][period] = { first: rows[0].t, last: rows.at(-1).t, bars: rows.length, crc: 1, off: 0, bytes: 10 }
    }
    return { symbol: sym, series, splits: [] }
  }
  const src = {
    reads: 0,
    loadIndex: vi.fn(async (sym) => { if (fail) throw fail; return index(sym) }),
    loadBars: vi.fn(async (sym, tf, { from, to }) => {
      src.reads++
      const by = pieces[sym]?.[String(tf)]
      if (!by) return null
      const rows = Object.values(by).filter((rs) => rs.at(-1).t >= from && rs[0].t <= to).flat().sort((a, b) => a.t - b.t)
      const col = (k) => Float64Array.from(rows, (b) => b[k])
      return { t: col('t'), o: col('o'), h: col('h'), l: col('l'), c: col('c'), v: col('v'), n: col('v') }
    }),
  }
  return src
}
/** THE ORIGIN'S `to=` RULE (api/services/bars_fetch `_get_bars_to_response` + bars_sqlite.get_bars_before): the newest
 *  `bars` rows with t <= 23:59:59 America/New_York of the `to` date, oldest first. */
function originTo(rows, toIso, bars) {
  const cutoff = etMidnightEpoch(isoAdd(toIso, 1)) - 1
  const at = rows.filter((b) => b.t <= cutoff)
  return at.slice(Math.max(0, at.length - bars))
}
const parseUrl = (url) => { const u = new URL(url, 'http://x'); return { sym: decodeURIComponent(u.pathname.split('/').pop()), tf: u.searchParams.get('tf'), bars: Number(u.searchParams.get('bars')), to: u.searchParams.get('to') } }
/** A mock /api/bars over `market` (the origin), recording every URL. */
function originOf(market) {
  const urls = []
  const request = vi.fn(async (url) => {
    urls.push(url)
    const q = parseUrl(url)
    const rows = market[q.sym]?.[q.tf] ?? []
    return { ticker: q.sym, tf: q.tf, bars: q.to ? originTo(rows, q.to, q.bars) : rows.slice(-q.bars) }
  })
  return { request, urls }
}

function net({ request, history = null, now = undefined, listingOf = undefined }) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), frame: (fn) => fn() })
  const timers = []
  const network = createNetwork({
    registry, request, history, ...(now ? { now } : {}), ...(listingOf ? { listingOf } : {}), idle: (fn) => { fn(); return () => {} },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    isHidden: () => false, onVisible: () => () => {},
  })
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((res) => setTimeout(res, 0)) }
  const run = async () => { const t = timers.shift(); t?.fn(); await flush() }
  return { registry, network, run, timers, flush }
}
const ohlcv = (rows) => rows.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))
const winKey = (sym, tf, iso, session = 'rth') => keyOf({ sym, tf, session, window: viewWindowOfDate(iso, tf) })

// one market for W1/W2/W4: 5m bars 2006-01-02 .. 2006-03-31, the lake holding them through 03-30
const M = { ABC: { 5: makeSeries(7, 5, '2006-01-02', '2006-03-31') } }
const LAKE_THROUGH = etMidnightEpoch('2006-03-31') - 1

describe('W1 — a window inside the lake sends no /api/bars', () => {
  it('lands as the window\'s one answer, from the lake, equal to the origin\'s', async () => {
    const origin = originOf(M)
    const source = fakeSource(M, { through: LAKE_THROUGH })
    const { registry, network, run } = net({ request: origin.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    network.start(K)
    await run()
    expect(origin.urls, 'no /api/bars for a window the lake holds').toEqual([])
    expect(source.reads).toBe(1)
    expect(network.answered(K)).toBe(true)
    expect(network.filling(K)).toBe(false)
    expect(network.windowSource(K)).toBe('lake')
    const s = registry.peek(K)
    expect(s.restSeen).toBe(true)
    const want = originTo(M.ABC[5], '2006-02-15', s.bars.length)
    expect(s.bars.length).toBeGreaterThan(100)
    expect(ohlcv(s.bars)).toEqual(want)
    expect(s.bars.at(-1).t).toBeLessThanOrEqual(windowEndOf(viewWindowOfDate('2006-02-15', '5').to))
    // and the store's facade says the read asks the lake (PR 1.2's date warm keys on it)
    expect(network.lakeCarriesWindow(K)).toBe(true)
    expect(network.lakeCarries(K), 'a window is never deepened by the lake (read once, whole)').toBe(false)
  })

  it('a warm (fetchOnce, &warm=1) of a window inside the lake sends nothing to the origin either', async () => {
    const origin = originOf(M)
    const { network } = net({ request: origin.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
    const K = winKey('ABC', '5', '2006-03-10')
    const res = await network.fetchOnce(K, { priority: 'background', depth: 4000, warm: true })
    expect(res.ok).toBe(true)
    expect(origin.urls).toEqual([])
  })
})

describe('W2 — the origin answers what the lake cannot', () => {
  it('a window past the lake\'s newest session asks the origin, with its `to=`', async () => {
    const origin = originOf(M)
    const { network, run } = net({ request: origin.request, history: createHistoryFeed({ source: fakeSource(M, { through: etMidnightEpoch('2006-03-20') - 1 }) }) })
    const K = winKey('ABC', '5', '2006-03-24')   // the lake ends Fri 03-17
    network.start(K)
    await run()
    expect(origin.urls.length).toBe(1)
    expect(origin.urls[0]).toMatch(/[?&]to=2006-03-24(?:&|$)/)
    expect(network.windowSource(K)).toBe('origin')
  })

  it('the window\'s own day not yet in the lake (published a session behind) is the origin\'s', async () => {
    const origin = originOf(M)
    const { network, run } = net({ request: origin.request, history: createHistoryFeed({ source: fakeSource(M, { through: etMidnightEpoch('2006-03-30') - 1 }) }) })
    network.start(winKey('ABC', '5', '2006-03-30'))
    await run()
    expect(origin.urls.length).toBe(1)
    // ...and the day it does hold is the lake's
    const o2 = originOf(M)
    const n2 = net({ request: o2.request, history: createHistoryFeed({ source: fakeSource(M, { through: etMidnightEpoch('2006-03-30') - 1 }) }) })
    n2.network.start(winKey('ABC', '5', '2006-03-29'))
    await n2.run()
    expect(o2.urls).toEqual([])
  })

  it('a symbol the lake does not hold, and a lake that fails, ask the origin', async () => {
    const market = { ...M, NEW: { 5: makeSeries(3, 5, '2006-02-01', '2006-03-31') } }
    const origin = originOf(market)
    const { network, run } = net({ request: origin.request, history: createHistoryFeed({ source: fakeSource(M) }) })
    network.start(winKey('NEW', '5', '2006-03-01'))
    await run()
    expect(origin.urls.length).toBe(1)
    const o2 = originOf(M)
    const n2 = net({ request: o2.request, history: createHistoryFeed({ source: fakeSource(M, { fail: new Error('edge 502') }) }) })
    const K = winKey('ABC', '5', '2006-03-01')
    n2.network.start(K)
    await n2.run()
    expect(o2.urls.length).toBe(1)
    expect(n2.registry.peek(K).bars.length).toBeGreaterThan(0)
  })

  it('⛔ a seam that disagrees >2% with bars the page holds (a split the lake has not caught up with) asks the origin', async () => {
    const origin = originOf(M)
    const { registry, network, run } = net({ request: origin.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
    // the plain key holds the newest bars on another basis (x0.5: a 2-for-1 split)
    const plain = keyOf({ sym: 'ABC', tf: '5' })
    const newest = M.ABC[5].slice(-500).map((b) => ({ ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 }))
    registry.dispatch(plain, { type: 'rest-full', key: plain, gen: registry.getSnapshot(plain).gen, payload: { ticker: 'ABC', tf: '5', bars: newest } })
    const K = winKey('ABC', '5', '2006-03-30')
    network.start(K)
    await run()
    expect(origin.urls.length, 'the lake window shares bars with the held series and disagrees: the origin').toBe(1)
    expect(network.windowSource(K)).toBe('origin')
    // the same held series on the SAME basis: the lake answers
    const o2 = originOf(M)
    const n2 = net({ request: o2.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
    n2.registry.dispatch(plain, { type: 'rest-full', key: plain, gen: n2.registry.getSnapshot(plain).gen, payload: { ticker: 'ABC', tf: '5', bars: M.ABC[5].slice(-500) } })
    n2.network.start(K)
    await n2.run()
    expect(o2.urls).toEqual([])
  })
})

// (2026-12-10, GO TO A DATE on a zoomed-out chart) the present key's own rows answer the window where they hold all of it
describe('W7 — a window the page already holds asks nobody', () => {
  const NOON = Date.UTC(2026, 10, 24, 17)   // Tue 12:00 ET
  /** The present chart answered `held` (the server's newest rows), then the date is gone to `later` ms after. */
  const goTo = async ({ held = M.ABC[5], iso = '2006-03-10', session = 'rth', at = NOON, later = 0, daily = null, seriesFrom = null, lake = M } = {}) => {
    const clock = { ms: at }
    const origin = originOf({ ABC: { 5: M.ABC[5] } })
    const request = vi.fn(async (url) => (url.includes('to=') ? origin.request(url) : { ticker: 'ABC', tf: '5', bars: held, ...(seriesFrom != null ? { series_from: seriesFrom } : {}) }))
    const source = fakeSource(lake, { through: LAKE_THROUGH })
    const n = net({ request, history: createHistoryFeed({ source }), now: () => clock.ms })
    await n.network.fetchOnce(keyOf({ sym: 'ABC', tf: '5' }), { priority: 'visible', depth: 12000 })
    if (daily) n.registry.dispatch('ABC_D', { type: 'rest-full', key: 'ABC_D', gen: n.registry.getSnapshot('ABC_D').gen, payload: { ticker: 'ABC', tf: 'D', bars: daily } })
    source.reads = 0
    const asked = request.mock.calls.length
    clock.ms += later
    const K = winKey('ABC', '5', iso, session)
    await n.network.fetchOnce(K, { priority: 'visible', depth: 2000, session })
    return { from: n.network.windowSource(K), bars: ohlcv(n.registry.peek(K)?.bars ?? []), asks: request.mock.calls.length - asked, reads: source.reads }
  }
  /** the symbol's daily bars over the market, at `x` times its prices */
  const dailyAt = (x) => {
    const days = new Map()
    for (const b of keepRthBars(M.ABC[5])) {
      const d = new Date((b.t - 5 * 3600) * 1000).toISOString().slice(0, 10)
      const o = days.get(d)
      if (!o) days.set(d, { ...b, t: Date.parse(`${d}T00:00:00Z`) / 1000 })
      else { o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c }
    }
    return [...days.values()].map((b) => ({ ...b, o: b.o * x, h: b.h * x, l: b.l * x, c: b.c * x }))
  }
  it('the rows the origin would answer, from the present key: no /api/bars, no lake read', async () => {
    const g = await goTo()
    expect(g.from).toBe('held')
    expect(g.asks).toBe(0)
    expect(g.reads).toBe(0)
    // (the regular-hours rows: what the chart draws of the origin's answer, and all the lake's window holds)
    expect(g.bars.length).toBeGreaterThanOrEqual(2000)
    expect(g.bars).toEqual(originTo(keepRthBars(M.ABC[5]), '2006-03-10', g.bars.length))
  })
  it('CONTROL a few rows short, the date past the held rows, an extended view: read as before', async () => {
    expect((await goTo({ held: M.ABC[5].slice(-4000) })).from, '4,000 rows, fewer of them before the date than the 813 regular-hours rows a 2,000-row answer draws').not.toBe('held')
    expect((await goTo({ held: M.ABC[5].filter((b) => b.t <= etMidnightEpoch('2006-03-10') + 12 * 3600) })).from, 'its last day half held').not.toBe('held')
    expect((await goTo({ session: 'eth' })).from, 'extended').not.toBe('held')
  })
  it('(2026-12-10) the rows a view DRAWS are what must be held: a wide read counts the whole day', async () => {
    expect((await goTo({ held: M.ABC[5].slice(-6000) })).from, '1,300 regular-hours rows before the date, 813 drawn of 2,000').toBe('held')
  })
  it('⛔ rows whose last answer is not from the last minutes: read as before', async () => {
    expect((await goTo({ later: HELD_WINDOW_MAX_AGE_MS })).from, 'CONTROL').toBe('held')
    expect((await goTo({ later: HELD_WINDOW_MAX_AGE_MS + 1 })).from).not.toBe('held')
  })
  it('⛔ an answer of the day before (a split takes effect overnight): read as before', async () => {
    expect((await goTo({ at: Date.UTC(2026, 10, 25, 4, 57, 30), later: 60_000 })).from, 'CONTROL 23:57:30 to 23:58:30 ET').toBe('held')
    expect((await goTo({ at: Date.UTC(2026, 10, 25, 4, 59, 30), later: 60_000 })).from, '23:59:30 to 00:00:30 ET').not.toBe('held')
  })
  it('⛔ rows on other prices than the daily bars held (a split between): read as before', async () => {
    expect((await goTo({ daily: dailyAt(1) })).from, 'CONTROL the same prices').toBe('held')
    expect((await goTo({ daily: dailyAt(0.5) })).from, 'a 2-for-1 split').not.toBe('held')
  })

  // ⭐ (2026-12-15) A YOUNG LISTING'S WHOLE SERIES IS SHORT BY RIGHT: the server stated where its rows start (`series_from`)
  // and the present key holds them from there, so the window is every row from that start to the date, as the origin's is
  // (the 12-14/12-15 sweeps: SPYQ 60m at 2025-01-19 waited 2.1 s on the origin for rows the page held)
  it('a whole series (series_from stated and held) shorter than the rows asked: the held rows, every one to the date', async () => {
    const LIST = etMidnightEpoch('2006-03-01')
    const young = M.ABC[5].filter((b) => b.t >= LIST)
    const lake = { ABC: { 5: young } }   // (the lake holds nothing older than the listing either)
    const g = await goTo({ held: young, seriesFrom: young[0].t, lake })
    expect(g.from).toBe('held')
    expect(g.asks).toBe(0)
    const cut = windowEndOf(viewWindowOfDate('2006-03-10', '5').to)
    const want = keepRthBars(young).filter((b) => b.t <= cut)
    expect(want.length, 'NON-VACUITY: fewer than the 813 a 2,000-row answer draws').toBeLessThan(813)
    expect(g.bars).toEqual(ohlcv(want))
    // the copy short of everything (fewer rows held than a view draws): the same
    const tiny = M.ABC[5].filter((b) => b.t >= etMidnightEpoch('2006-03-28'))
    expect(tiny.length, 'NON-VACUITY: plain-short').toBeLessThan(813)
    expect((await goTo({ held: tiny, seriesFrom: tiny[0].t, iso: '2006-03-29', lake: { ABC: { 5: tiny } } })).from).toBe('held')
  })
  it('⛔ CONTROL short without the whole-series proof: read as before', async () => {
    const young = M.ABC[5].filter((b) => b.t >= etMidnightEpoch('2006-03-01'))
    const lake = { ABC: { 5: young } }
    expect((await goTo({ held: young, lake })).from, 'no series_from stated').not.toBe('held')
    expect((await goTo({ held: young, seriesFrom: young[0].t - 86400, lake })).from, 'the held rows do not reach the stated start').not.toBe('held')
    expect((await goTo({ held: young, seriesFrom: young[0].t, iso: '2006-02-20', lake })).from, 'a date before the listing: no row held, the origin says').toBe('origin')
  })

  // ⭐ (2026-12-13, FIX F step 2) BIIB 60m at a date: the read of a key that carries its session is in THAT session
  // (barsUrl: `p.session` wins), so the askers' session no longer refuses a regular-hours 60m key's own rows
  it('a regular-hours 60m key is answered from its held rows when its asker names the extended hours', async () => {
    // the regular session's 60m grid (09:30, 10:30, ... 15:30 ET), deep enough for a first page before the date
    const all60 = []
    const r = rng(11)
    let px = 40
    for (let d = '2005-01-03'; d <= '2006-03-31'; d = isoAdd(d, 1)) {
      if (weekday(d) === 0 || weekday(d) === 6) continue
      for (let h = 0; h < 7; h++) {
        const o = px
        px = Math.max(1, Math.round((px + r.float(-0.3, 0.3)) * 100) / 100)
        all60.push({ t: etMidnightEpoch(d) + 9.5 * 3600 + h * 3600, o, h: Math.max(o, px) + 0.05, l: Math.min(o, px) - 0.05, c: px, v: r.int(1, 5000) })
      }
    }
    const rth60 = keepRthBars(all60)   // (a half day's afternoon hours are no regular-session bars)
    expect(rth60.length, 'NON-VACUITY: deep enough').toBeGreaterThan(2000)
    const H = { ABC: { 60: rth60 } }
    const go = async (warmSession, key = winKey('ABC', '60', '2006-03-10', 'rth')) => {
      const origin = originOf(H)
      const request = vi.fn(async (url) => (url.includes('to=') ? origin.request(url) : { ticker: 'ABC', tf: '60', bars: rth60 }))
      const n = net({ request, history: createHistoryFeed({ source: fakeSource(H, { through: LAKE_THROUGH }) }), now: () => NOON })
      await n.network.fetchOnce(keyOf({ sym: 'ABC', tf: '60', session: 'rth' }), { priority: 'visible', depth: 12000 })
      const asked = request.mock.calls.length
      await n.network.fetchOnce(key, { priority: 'visible', session: warmSession })
      return { from: n.network.windowSource(key), asks: request.mock.calls.length - asked }
    }
    expect(await go('rth'), 'CONTROL the regular hours named').toEqual({ from: 'held', asks: 0 })
    expect(await go('eth'), 'a warm naming the extended hours (the read is in the 60m key session: regular hours)').toEqual({ from: 'held', asks: 0 })
  })

  // ⭐ (2026-12-13, FIX F step 1) where each date-window read was answered from, and which rule refused the held rows
  describe('the date-window diagnostics (`uct.deviceStore.diag` = 1)', () => {
    const last = () => window.__uctDateWindow?.log?.at(-1) ?? null
    const on = () => { localStorage.setItem('uct.deviceStore.diag', '1'); window.__uctDateWindow?.clear?.() }
    const off = () => { localStorage.removeItem('uct.deviceStore.diag'); delete window.__uctDateWindow }
    it('records the source, and the rule that refused the held rows', async () => {
      on()
      try {
        const held = await goTo()
        expect(last()).toMatchObject({ source: 'held', gate: null, rows: held.bars.length })
        expect(last().key).toMatch(/^ABC_5@to=/)
        const aged = await goTo({ later: HELD_WINDOW_MAX_AGE_MS + 1 })
        expect(last()).toMatchObject({ source: aged.from, gate: 'answer-age' })
        expect(last().ms).toEqual(expect.any(Number))
        await goTo({ daily: dailyAt(0.5) })
        expect(last().gate).toBe('daily-disagrees')
        await goTo({ session: 'eth' })
        expect(last().gate).toBe('session')
        await goTo({ held: M.ABC[5].slice(-4000) })
        expect(last().gate).toBe('rows-back-short')
      } finally { off() }
    })
    it('CONTROL off: nothing is kept', async () => {
      off()
      await goTo()
      expect(window.__uctDateWindow).toBeUndefined()
    })
  })
})

describe('W3 — the lake\'s window equals the origin\'s `to=` answer, on 20 fixture symbols', () => {
  // [symbol, tf, series from, series to, window date, bars asked, extra]
  const CASES = [
    ['F01', 1, '2006-01-03', '2006-03-31', '2006-02-01', 1152],                // a month piece's first day
    ['F02', 1, '2006-01-03', '2006-03-31', '2006-01-31', 1152],                // ...and its last
    ['F03', 1, '2006-03-01', '2006-04-28', '2006-04-03', 4000],                // across the DST change (03-? 2006: 04-02)
    ['F04', 5, '2006-01-02', '2006-12-29', '2006-04-03', 1152],                // a quarter piece's first day
    ['F05', 5, '2006-01-02', '2006-12-29', '2006-06-30', 4000],                // ...its last, the read spans two pieces
    ['F06', 5, '2006-01-02', '2006-12-29', '2006-10-30', 2000],                // the fall DST change (2006-10-29)
    ['F07', 5, '2006-01-02', '2006-12-29', '2006-07-01', 1152],                // a Saturday: Friday's bars
    ['F08', 5, '2006-01-02', '2006-12-29', '2006-07-04', 1152, { holidays: ['2006-07-04'] }],   // a holiday
    ['F09', 15, '2004-01-02', '2007-12-31', '2006-01-03', 1152],               // a year piece's first day
    ['F10', 15, '2004-01-02', '2007-12-31', '2005-12-30', 4000],               // ...its last
    ['F11', 15, '2004-01-02', '2007-12-31', '2007-12-31', 1152],               // the lake's newest day
    ['F12', 30, '2003-09-02', '2008-12-31', '2003-09-30', 4000],               // before the depth asked: all there is
    ['F13', 30, '2003-09-02', '2008-12-31', '2008-06-16', 1152],
    ['F14', 60, '2003-09-02', '2010-12-31', '2009-03-09', 1000],               // several year pieces
    ['F15', 60, '2003-09-02', '2010-12-31', '2010-12-31', 6000],               // deep, spanning years
    ['F16', 5, '2006-05-15', '2006-12-29', '2006-05-15', 1152],                // a listing's first day
    ['F17', 5, '2006-05-15', '2006-12-29', '2006-05-22', 4000],                // a listing a week old: short history
    ['F18', 1, '2006-11-01', '2006-11-30', '2006-11-24', 1152, { holidays: ['2006-11-23'] }],   // after a holiday
    ['F19', 30, '2005-01-03', '2006-12-29', '2006-01-02', 1152, { holidays: ['2006-01-02'] }],   // a holiday at a year's start
    ['F20', 15, '2004-01-02', '2007-12-31', '2006-08-16', 1],                  // one bar
  ]
  it('has its 20 cases', () => { expect(new Set(CASES.map((c) => c[0])).size).toBe(20) })
  for (const [sym, tf, from, to, date, bars, extra = {}] of CASES) {
    it(`${sym}: ${tf}m at ${date}, ${bars} bars`, async () => {
      const market = { [sym]: { [tf]: makeSeries(Number(sym.slice(1)), tf, from, to, extra) } }
      const K = winKey(sym, String(tf), date)
      // the origin alone (no lake), then the lake
      const o1 = originOf(market)
      const viaOrigin = net({ request: o1.request })
      await viaOrigin.network.fetchOnce(K, { depth: bars, priority: 'visible' })
      expect(o1.urls.length).toBe(1)
      const asked = parseUrl(o1.urls[0]).bars
      const o2 = originOf(market)
      const src = fakeSource(market)
      const viaLake = net({ request: o2.request, history: createHistoryFeed({ source: src }) })
      await viaLake.network.fetchOnce(K, { depth: bars, priority: 'visible' })
      const a = ohlcv(viaOrigin.registry.peek(K).bars)
      const b = ohlcv(viaLake.registry.peek(K).bars)
      expect(a.length, 'non-vacuity: the origin answered bars').toBeGreaterThan(0)
      // a whole window sends nothing to the origin; one that is all there is (short of the asked: a listing's first week,
      // the 2003-09 floor) asks it beside the lake (review of #2986, F1's mirror) and lands the lake's, the same bars
      expect(o2.urls.length, 'the lake answered').toBe(a.length >= asked ? 0 : 1)
      expect(viaLake.network.windowSource(K)).toBe('lake')
      expect(a).toEqual(originTo(market[sym][tf], date, asked))
      expect(b).toEqual(a)
      // ...in ONE read of the pieces: the piece the cutoff falls in counts only its share before it, so the older piece
      // the window needs is asked with it (a read that came up short would cost a second round trip on first paint)
      expect(src.reads, 'one lake read').toBe(1)
    })
  }
})

describe('W4 — no second full draw', () => {
  it('the window\'s bars change ONCE, and nothing follows: no lake join, no scroll-back, no poll', async () => {
    const origin = originOf(M)
    const source = fakeSource(M, { through: LAKE_THROUGH })
    const { registry, network, run, timers } = net({ request: origin.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const seen = []
    registry.subscribe(K, () => { const s = registry.peek(K); if (seen.at(-1) !== s.bars) seen.push(s.bars) })
    network.start(K)
    await run()
    for (let i = 0; i < 5 && timers.length; i++) await run()
    expect(seen.filter((b) => b.length).length, 'one set of bars, drawn once').toBe(1)
    expect(source.reads, 'one lake read').toBe(1)
    expect(timers.filter((t) => Number.isFinite(t.ms)).length, 'no poll scheduled for a window').toBe(0)
    expect(origin.urls).toEqual([])
  })
})

describe("W5 — one reader's abort is never another's", () => {
  it('a warm aborted mid-read answers nothing; a chart reading another window of the symbol meanwhile reads the lake', async () => {
    const origin = originOf(M)
    let release
    const gate = new Promise((r) => { release = r })
    const source = fakeSource(M, { through: LAKE_THROUGH })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym, o) => { await gate; return inner(sym, o) })
    const { registry, network, flush } = net({ request: origin.request, history: createHistoryFeed({ source }) })
    const K1 = winKey('ABC', '5', '2006-02-15')
    const K2 = winKey('ABC', '5', '2006-02-16')
    const ac = new AbortController()
    const warm = network.fetchOnce(K1, { priority: 'background', warm: true, signal: ac.signal })
    const chart = network.fetchOnce(K2, { priority: 'visible' })
    ac.abort()
    release()
    await flush()
    expect((await warm).aborted).toBe(true)
    expect((await chart).ok).toBe(true)
    expect(registry.peek(K2).bars.length).toBeGreaterThan(0)
    expect(registry.peek(K1)?.bars.length ?? 0, 'the aborted read landed nothing').toBe(0)
    expect(origin.urls, 'and neither fell back to the origin').toEqual([])
    // the index read is the symbol's, shared: no reader's signal ever reaches it
    expect(source.loadIndex.mock.calls.every((c) => !c[1]?.signal)).toBe(true)
  })
})

describe('W6 — a window\'s prime warms exactly the pieces its read takes', () => {
  it('the piece the cutoff falls in and the older one the read needs (a month piece\'s first day, 1m)', async () => {
    const market = { PRM: { 1: makeSeries(41, 1, '2006-01-03', '2006-03-31') } }
    const source = fakeSource(market)
    const warmed = []
    source.warmPieces = vi.fn(async (sym, series, entries) => { for (const e of entries) warmed.push(e.period) })
    const feed = createHistoryFeed({ source })
    const K = winKey('PRM', '1', '2006-02-01')
    feed.prime(K)
    await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0))
    const got = await feed.windowBars(K, { bars: 1152 })
    const read = new Set(got.bars.map((b) => periodOf(1, b.t)))
    expect([...read].sort()).toEqual(['2006-01', '2006-02'])
    for (const p of read) expect(warmed, `piece ${p} warmed`).toContain(p)
  })

  it('an aborted prime asks no piece, and the same key primes again when asked again', async () => {
    const source = fakeSource(M, { through: LAKE_THROUGH })
    source.warmPieces = vi.fn(async () => {})
    const feed = createHistoryFeed({ source })
    const K = winKey('ABC', '5', '2006-02-15')
    const ac = new AbortController()
    feed.prime(K, { signal: ac.signal })
    ac.abort()
    await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0))
    expect(source.warmPieces).not.toHaveBeenCalled()
    feed.prime(K)
    await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0))
    expect(source.warmPieces).toHaveBeenCalledTimes(1)
  })
})

describe('W7 — a piece whose bars sit late in its span still yields the whole window', () => {
  it('the share estimate over-counts the cut piece; the deficit is read from the older piece (exact, oldest first)', async () => {
    // February trades on the 1st and from the 21st only: its share before 02-21 is estimated ~70% of its bars, but holds 2 days
    const jan = makeSeries(71, 1, '2006-01-03', '2006-01-31')
    const feb = [...makeSeries(72, 1, '2006-02-01', '2006-02-01'), ...makeSeries(73, 1, '2006-02-21', '2006-02-28')]
    const market = { GAP: { 1: [...jan, ...feb] } }
    const source = fakeSource(market)
    const feed = createHistoryFeed({ source })
    const K = winKey('GAP', '1', '2006-02-21')
    const got = await feed.windowBars(K, { bars: 3000 })
    expect(ohlcv(got.bars)).toEqual(originTo(market.GAP[1], '2006-02-21', 3000))
    expect(got.bars.length).toBe(3000)
    expect(source.reads, 'the first read came up short: one more for the deficit').toBe(2)
  })
})

describe('W8 — a slow (cold) lake races the origin after a head start; a warm lake answers alone', () => {
  const fire = async (h, ms) => { const i = h.timers.findIndex((t) => t.ms === ms); if (i < 0) return false; const [t] = h.timers.splice(i, 1); t.fn(); await h.flush(); return true }
  function gatedLake(market, opts) {
    const source = fakeSource(market, opts)
    let open
    const gate = new Promise((r) => { open = r })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
    return { source, open }
  }
  function gatedOrigin(market) {
    const o = originOf(market)
    const pend = []
    const request = vi.fn((url, opts) => new Promise((resolve, reject) => {
      o.urls.push(url)
      opts?.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      pend.push({ url, opts, go: (extra = {}) => { const q = parseUrl(url); resolve({ ticker: q.sym, tf: q.tf, bars: originTo(market[q.sym][q.tf], q.to, q.bars), ...extra }) } })
    }))
    return { request, urls: o.urls, pend }
  }

  it('the lake silent past the head start: the origin is asked beside it; the origin first lands ONCE, the lake later changes nothing', async () => {
    const { WINDOW_LAKE_HEAD_START_MS } = await import('./network')
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const seen = []
    h.registry.subscribe(K, () => { const b = h.registry.peek(K).bars; if (b.length && seen.at(-1) !== b) seen.push(b) })
    h.network.start(K)
    await h.run()
    expect(o.urls, 'the lake has its head start').toEqual([])
    expect(await fire(h, WINDOW_LAKE_HEAD_START_MS)).toBe(true)
    expect(o.urls.length).toBe(1)
    expect(o.urls[0]).toMatch(/[?&]to=2006-02-15(?:&|$)/)
    o.pend[0].go()
    await h.flush()
    expect(h.network.answered(K)).toBe(true)
    expect(h.network.windowSource(K)).toBe('origin')
    open()
    await h.flush()
    expect(seen.length, 'one draw: the lake answering later lands nothing').toBe(1)
    expect(WINDOW_LAKE_HEAD_START_MS).toBeLessThanOrEqual(100)
  })

  it('(2026-12-10) a WIDE read never races: the origin only once the lake refused, or had its whole wait', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS, WINDOW_RACE_MAX_ROWS } = await import('./network')
    const K = winKey('ABC', '5', '2006-02-15')
    for (const [depth, waits] of [[WINDOW_RACE_MAX_ROWS, WINDOW_LAKE_HEAD_START_MS], [WINDOW_RACE_MAX_ROWS + 1, WINDOW_LAKE_MAX_WAIT_MS]]) {
      const o = gatedOrigin(M)
      const h = net({ request: o.request, history: createHistoryFeed({ source: gatedLake(M, { through: LAKE_THROUGH }).source }) })
      h.registry.acquire(K)
      h.network.fetchOnce(K, { priority: 'visible', depth }).catch(() => {})
      await h.flush()
      expect(h.timers.map((t) => t.ms).filter((ms) => ms === WINDOW_LAKE_HEAD_START_MS || ms === WINDOW_LAKE_MAX_WAIT_MS), `${depth} rows`).toEqual([waits])
      expect(o.urls).toEqual([])
      await fire(h, waits)
      expect(o.urls.length, `${depth} rows: the lake still silent`).toBe(1)
    }
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(M, { through: etMidnightEpoch('2006-01-04') }) }) })
    h.registry.acquire(K)
    h.network.fetchOnce(K, { priority: 'visible', depth: WINDOW_RACE_MAX_ROWS + 1 }).catch(() => {})
    await h.flush()
    expect(o.urls.length, 'refused: the origin at once').toBe(1)
  })

  it('the lake answers after the head start but before the origin: the lake lands and the origin request is aborted', async () => {
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await fire(h, (await import('./network')).WINDOW_LAKE_HEAD_START_MS)
    expect(o.pend.length).toBe(1)
    open()
    await h.flush()
    expect(h.network.windowSource(K)).toBe('lake')
    expect(o.pend[0].opts.signal.aborted, 'the origin request given up').toBe(true)
    expect(ohlcv(h.registry.peek(K).bars)).toEqual(originTo(M.ABC[5], '2006-02-15', h.registry.peek(K).bars.length))
  })

  it('an origin answer that is `filling` (short) waits for the lake\'s complete one', async () => {
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await fire(h, (await import('./network')).WINDOW_LAKE_HEAD_START_MS)
    o.pend[0].go({ filling: true, bars: [] })
    await h.flush()
    expect(h.registry.peek(K)?.restSeen ?? false, 'the short answer does not land').toBe(false)
    open()
    await h.flush()
    expect(h.network.windowSource(K)).toBe('lake')
    expect(h.registry.peek(K).bars.length).toBeGreaterThan(100)
  })

  it('a warm (no chart) never races: a slow lake is waited for, the origin never asked', async () => {
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const { WINDOW_LAKE_HEAD_START_MS } = await import('./network')
    const res = h.network.fetchOnce(K, { priority: 'background', warm: true })
    await h.flush()
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_HEAD_START_MS)).toBe(false)
    open()
    expect((await res).ok).toBe(true)
    expect(o.urls).toEqual([])
  })
  // ⚡ (2026-12-19, the date box's read-ahead: chart/dateWarm `race`) a cold lake answered slower than the origin; the
  // read-ahead of the window Go reads next races them AT ONCE (no head start), and the first whole answer lands
  it('a RACED warm (`race`, the date read-ahead) asks the origin at once beside a slow lake; the origin lands, the lake changes nothing', async () => {
    const { WINDOW_LAKE_HEAD_START_MS } = await import('./network')
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const seen = []
    h.registry.subscribe(K, () => { const b = h.registry.peek(K).bars; if (b.length && seen.at(-1) !== b) seen.push(b) })
    const res = h.network.fetchOnce(K, { priority: 'background', warm: true, race: true })
    await h.flush()
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_HEAD_START_MS), 'no head start for the lake').toBe(false)
    expect(await fire(h, 0), 'the race starts at once').toBe(true)
    expect(o.urls.length, 'the origin is asked while the lake is still cold').toBe(1)
    expect(o.urls[0]).toMatch(/[?&]to=2006-02-15/)
    expect(o.urls[0], 'still a shed-able warm').toMatch(/[?&]warm=1(?:&|$)/)
    o.pend[0].go()
    expect((await res).ok).toBe(true)
    expect(h.network.windowSource(K)).toBe('origin')
    expect(seen.length).toBe(1)
    open()
    await h.flush()
    expect(seen.length, 'the lake landing later draws nothing').toBe(1)
  })
})

describe('W9 — a warm window\'s origin fallback is a shed-able warm (review of #2986, F1)', () => {
  const PAST = { through: etMidnightEpoch('2006-03-20') - 1 }   // the lake ends Fri 03-17: 03-24 is the origin's
  it('its `filling` answer arms no repeat: a date warm never turns into ten origin asks', async () => {
    const o = originOf(M)
    const request = vi.fn(async (url) => ({ ...(await o.request(url)), filling: true }))
    const h = net({ request, history: createHistoryFeed({ source: fakeSource(M, PAST) }) })
    const K = winKey('ABC', '5', '2006-03-24')
    h.registry.acquire(K)
    await h.network.fetchOnce(K, { priority: 'background', warm: true })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toMatch(/[?&]warm=1(?:&|$)/)
    expect(h.timers.filter((t) => t.ms === 3000).length, 'no fill repeat for a warm').toBe(0)
  })
  it('a chart that starts while the warm\'s origin request is out gets its OWN non-warm request; the warm shed sets no error', async () => {
    let fail
    const pend = []
    const request = vi.fn((url) => new Promise((resolve, reject) => {
      pend.push({ url, resolve, reject })
      fail = () => reject(Object.assign(new Error('shed'), { status: 503 }))
    }))
    const h = net({ request, history: createHistoryFeed({ source: fakeSource(M, PAST) }) })
    const K = winKey('ABC', '5', '2006-03-24')
    h.registry.acquire(K)
    const warm = h.network.fetchOnce(K, { priority: 'background', warm: true })
    await h.flush()
    expect(pend.length).toBe(1)
    expect(pend[0].url).toMatch(/[?&]warm=1(?:&|$)/)
    h.network.start(K)
    await h.run()
    fail()                       // the server sheds the warm
    await warm
    await h.flush()
    expect(h.registry.peek(K)?.error ?? null, 'a shed warm is not the chart\'s error').toBe(null)
    expect(pend.length, 'the chart\'s own request').toBe(2)
    expect(pend[1].url).not.toMatch(/[?&]warm=1(?:&|$)/)
  })
  it('a non-warm ask that joins while the lake is still read makes the fallback non-warm', async () => {
    const o = originOf(M)
    const source = fakeSource(M, PAST)
    let open
    const gate = new Promise((r) => { open = r })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-03-24')
    h.registry.acquire(K)
    const warm = h.network.fetchOnce(K, { priority: 'background', warm: true })
    const own = h.network.fetchOnce(K, { priority: 'visible' })
    open()
    await Promise.all([warm, own])
    expect(o.urls.length).toBe(1)
    expect(o.urls[0]).not.toMatch(/[?&]warm=1(?:&|$)/)
  })
})

describe('W10 — a split the lake has not caught up with shows on the DAILY bars the page holds (review of #2986)', () => {
  // the daily bars of M.ABC 5m (the origin's, on the present basis): each day's RTH range
  const dailyOf = (rows, scale = 1) => {
    const by = new Map()
    for (const b of rows) {
      const et = new Date((b.t - 5 * 3600) * 1000)
      const m = et.getUTCHours() * 60 + et.getUTCMinutes()
      if (m < 570 || m >= 960) continue
      const d = et.toISOString().slice(0, 10)
      const x = by.get(d)
      if (!x) by.set(d, { t: Date.parse(`${d}T00:00:00Z`) / 1000, o: b.o * scale, h: b.h * scale, l: b.l * scale, c: b.c * scale, v: b.v })
      else { x.h = Math.max(x.h, b.h * scale); x.l = Math.min(x.l, b.l * scale); x.c = b.c * scale }
    }
    return [...by.values()]
  }
  for (const [name, scale, viaOrigin] of [['the same basis: the lake answers', 1, 0], ['a 2-for-1 the lake has not applied: the origin answers', 0.5, 1]]) {
    it(name, async () => {
      const o = originOf(M)
      const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
      const D = keyOf({ sym: 'ABC', tf: 'D' })
      h.registry.dispatch(D, { type: 'rest-full', key: D, gen: h.registry.getSnapshot(D).gen, payload: { ticker: 'ABC', tf: 'D', bars: dailyOf(M.ABC[5], scale) } })
      expect(h.registry.peek(D).bars.length, 'non-vacuity: the daily bars are held').toBeGreaterThan(40)
      const K = winKey('ABC', '5', '2006-02-15')
      h.network.start(K)
      await h.run()
      expect(o.urls.length).toBe(viaOrigin)
      expect(h.network.windowSource(K)).toBe(viaOrigin ? 'origin' : 'lake')
    })
  }
})

describe('W11 — only a WHOLE answer wins the race (review of #2986, F1 blocker)', () => {
  const HS = async () => (await import('./network')).WINDOW_LAKE_HEAD_START_MS
  const fire = async (h, ms) => { const i = h.timers.findIndex((t) => t.ms === ms); if (i < 0) return false; const [t] = h.timers.splice(i, 1); t.fn(); await h.flush(); return true }
  function gatedLake(market, opts) {
    const source = fakeSource(market, opts)
    let open
    const gate = new Promise((r) => { open = r })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
    return { source, open }
  }
  function gatedOrigin(market) {
    const pend = []
    const request = vi.fn((url, opts) => new Promise((resolve, reject) => {
      opts?.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      const q = parseUrl(url)
      pend.push({ url, opts, q, go: (shape = (b) => b, extra = {}) => resolve({ ticker: q.sym, tf: q.tf, bars: shape(originTo(market[q.sym][q.tf], q.to, q.bars)), ...extra }) })
    }))
    return { request, pend }
  }
  const draws = (h, K) => { const seen = []; h.registry.subscribe(K, () => { const b = h.registry.peek(K)?.bars; if (b?.length && seen.at(-1) !== b) seen.push(b) }); return seen }

  for (const [name, shape] of [['a short UNFLAGGED origin (738 of the asked)', (b) => b.slice(-738)], ['an EMPTY origin window', () => []]]) {
    it(`${name} does not land over the lake: the lake's whole window lands, once`, async () => {
      const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
      const o = gatedOrigin(M)
      const h = net({ request: o.request, history: createHistoryFeed({ source }) })
      const K = winKey('ABC', '5', '2006-02-15')
      const seen = draws(h, K)
      h.network.start(K)
      await h.run()
      await fire(h, await HS())
      expect(o.pend.length).toBe(1)
      const asked = o.pend[0].q.bars
      o.pend[0].go(shape)
      await h.flush()
      expect(h.registry.peek(K)?.restSeen ?? false, 'the short origin answer did not land').toBe(false)
      open()
      await h.flush()
      expect(h.network.windowSource(K)).toBe('lake')
      expect(h.registry.peek(K).bars.length).toBe(asked)
      expect(ohlcv(h.registry.peek(K).bars)).toEqual(originTo(M.ABC[5], '2006-02-15', asked))
      expect(seen.length, 'one draw').toBe(1)
    })
  }

  it('the mirror: a SHORT lake (it starts later than the origin) does not win outright; the whole origin lands', async () => {
    const late = { ABC: { 5: M.ABC[5].filter((b) => b.t >= etMidnightEpoch('2006-02-10')) } }
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(late, { through: LAKE_THROUGH }) }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    expect(o.pend.length, 'the short lake asked the origin at once').toBe(1)
    const asked = o.pend[0].q.bars
    o.pend[0].go()
    await h.flush()
    expect(h.network.windowSource(K)).toBe('origin')
    expect(h.registry.peek(K).bars.length).toBe(asked)
  })

  it('both short: the LONGER lands (the lake here)', async () => {
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-01-05')   // 3 sessions: shorter than any first paint
    h.network.start(K)
    await h.run()
    await fire(h, await HS())
    o.pend[0].go((b) => b.slice(-50))
    open()
    await h.flush()
    expect(h.network.windowSource(K)).toBe('lake')
    expect(h.registry.peek(K).bars.length).toBeGreaterThan(50)
  })

  it('(F3) the caller\'s abort settles at once, even while the lake\'s index read hangs', async () => {
    const { source } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const ac = new AbortController()
    let settled = null
    h.network.fetchOnce(K, { priority: 'visible', signal: ac.signal }).then((v) => { settled = v })
    await h.flush()
    ac.abort()
    await h.flush()
    expect(settled?.aborted, 'settled without the lake or the head-start timer').toBe(true)
  })

  it('(F2) a throw in the lake\'s checks falls back to the origin, never errors the chart', async () => {
    const o = originOf(M)
    const feed = createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) })
    const history = { ...feed, windowBars: async (...a) => { const got = await feed.windowBars(...a); return got && { ...got, get newest() { throw new Error('a broken check') } } } }
    const h = net({ request: o.request, history })
    const P = keyOf({ sym: 'ABC', tf: '5' })
    h.registry.dispatch(P, { type: 'rest-full', key: P, gen: h.registry.getSnapshot(P).gen, payload: { ticker: 'ABC', tf: '5', bars: M.ABC[5].slice(-200) } })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    expect(o.urls.length).toBe(1)
    expect(h.registry.peek(K).error ?? null).toBe(null)
    expect(h.network.windowSource(K)).toBe('origin')
  })
})

describe('W12 — a split newer than the lake\'s publish (review of #2986, residual)', () => {
  const P = keyOf({ sym: 'ABC', tf: '5' })
  const holdPlain = (h, scale) => h.registry.dispatch(P, { type: 'rest-full', key: P, gen: h.registry.getSnapshot(P).gen,
    payload: { ticker: 'ABC', tf: '5', bars: M.ABC[5].slice(-300).map((b) => ({ ...b, o: b.o * scale, h: b.h * scale, l: b.l * scale, c: b.c * scale })) } })
  for (const [name, scale, via] of [['the held present key on the lake\'s basis: the lake', 1, 'lake'], ['the held present key after a 2-for-1 the lake has not applied: the origin', 0.5, 'origin']]) {
    it(name, async () => {
      const o = originOf(M)
      const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
      holdPlain(h, scale)
      const K = winKey('ABC', '5', '2006-02-15')   // shares no bar with the present key: only the lake's newest session can tell
      h.network.start(K)
      await h.run()
      expect(h.network.windowSource(K)).toBe(via)
    })
  }
  it('a stale split table (splits_as_of more than LAKE_SPLITS_STALE_DAYS behind the lake\'s newest bar): the origin', async () => {
    const o = originOf(M)
    const src = fakeSource(M, { through: LAKE_THROUGH })
    const inner = src.loadIndex
    src.loadIndex = vi.fn(async (sym) => ({ ...(await inner(sym)), splits_as_of: '2006-03-01' }))
    const h = net({ request: o.request, history: createHistoryFeed({ source: src }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('origin')
    const src2 = fakeSource(M, { through: LAKE_THROUGH })
    const inner2 = src2.loadIndex
    src2.loadIndex = vi.fn(async (sym) => ({ ...(await inner2(sym)), splits_as_of: '2006-03-29' }))
    const h2 = net({ request: originOf(M).request, history: createHistoryFeed({ source: src2, now: () => Date.parse('2006-03-31T20:00:00Z') }) })
    h2.network.start(K)
    await h2.run()
    expect(h2.network.windowSource(K), 'a fresh table: the lake').toBe('lake')
  })
})

describe('W13 — review of #2986 round 3: a ceiling on the lake wait (F-A), a warm short lake (F-B), a stalled publish (F-C)', () => {
  const fire = async (h, ms) => { const i = h.timers.findIndex((t) => t.ms === ms); if (i < 0) return false; const [t] = h.timers.splice(i, 1); t.fn(); await h.flush(); return true }
  function stalledLake(market, opts) {
    const source = fakeSource(market, opts)
    source.loadIndex = vi.fn(() => new Promise(() => {}))   // R2 / the index read never settles
    return source
  }
  function gatedOrigin(market) {
    const pend = []
    const request = vi.fn((url, opts) => new Promise((resolve, reject) => {
      opts?.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      const q = parseUrl(url)
      pend.push({ url, q, go: (shape = (b) => b, extra = {}) => resolve({ ticker: q.sym, tf: q.tf, bars: shape(originTo(market[q.sym][q.tf], q.to, q.bars)), ...extra }) })
    }))
    return { request, pend }
  }
  for (const [name, extra, repeat] of [['a short unflagged origin', {}, false], ['a short FILLING origin (it keeps its repeat)', { filling: true }, true]]) {
    it(`(F-A) a lake that never answers: ${name} lands WINDOW_LAKE_MAX_WAIT_MS after it answered`, async () => {
      const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS, WINDOW_FILL_RETRY_S } = await import('./network')
      const o = gatedOrigin(M)
      const h = net({ request: o.request, history: createHistoryFeed({ source: stalledLake(M, { through: LAKE_THROUGH }) }) })
      const K = winKey('ABC', '5', '2006-02-15')
      h.network.start(K)
      await h.run()
      await fire(h, WINDOW_LAKE_HEAD_START_MS)
      o.pend[0].go((b) => b.slice(-738), extra)
      await h.flush()
      expect(h.registry.peek(K)?.restSeen ?? false, 'waits for the lake a while').toBe(false)
      expect(await fire(h, WINDOW_LAKE_MAX_WAIT_MS)).toBe(true)
      expect(h.registry.peek(K).bars.length, 'the origin\'s rows land').toBe(738)
      expect(h.network.windowSource(K)).toBe('origin')
      expect(h.timers.some((t) => t.ms === WINDOW_FILL_RETRY_S * 1000), 'a filling answer keeps its repeat').toBe(repeat)
    })
  }
  it('(F-B) a warm whose lake window is SHORT asks the origin on the warm lane and lands the longer', async () => {
    const late = { ABC: { 5: M.ABC[5].filter((b) => b.t >= etMidnightEpoch('2006-02-10')) } }
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(late, { through: LAKE_THROUGH }) }) })
    const K = winKey('ABC', '5', '2006-02-15')
    await h.network.fetchOnce(K, { priority: 'background', warm: true })
    expect(o.urls.length, 'the origin asked').toBe(1)
    expect(o.urls[0]).toMatch(/[?&]warm=1(?:&|$)/)
    const asked = parseUrl(o.urls[0]).bars
    expect(h.registry.peek(K).bars.length, 'the whole origin, not the short lake').toBe(asked)
    expect(h.network.windowSource(K)).toBe('origin')
  })
  it('(F-B) CONTROL: a warm whose lake window is whole asks nothing', async () => {
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }) })
    await h.network.fetchOnce(winKey('ABC', '5', '2006-02-15'), { priority: 'background', warm: true })
    expect(o.urls).toEqual([])
  })
  it('(F-C) publishing stopped: the newest bar and the stamp agree, but the wall clock is weeks past both: the origin', async () => {
    const mk = (nowIso) => {
      const src = fakeSource(M, { through: LAKE_THROUGH })
      const inner = src.loadIndex
      src.loadIndex = vi.fn(async (sym) => ({ ...(await inner(sym)), splits_as_of: '2006-03-30' }))
      const h = net({ request: originOf(M).request, history: createHistoryFeed({ source: src, now: () => Date.parse(nowIso) }) })
      return h
    }
    const K = winKey('ABC', '5', '2006-02-15')
    const stopped = mk('2006-05-01T15:00:00Z')
    stopped.network.start(K)
    await stopped.run()
    expect(stopped.network.windowSource(K)).toBe('origin')
    const fresh = mk('2006-03-31T20:00:00Z')
    fresh.network.start(K)
    await fresh.run()
    expect(fresh.network.windowSource(K), 'published yesterday: the lake').toBe('lake')
  })
})

// ⭐ (2026-12-15) The cloud lake refresh failed on R2 403 from 12-09, so its newest bar and its split stamp stayed at 12-04 and
// F-C's wall-clock rule refused every date window from 12-12 on (the 12-14/12-15 sweeps: 243 of 243 lake reads refused, every
// 5m jump to an old date then waited on the origin, 500-1,100 ms). A stopped publish can only miss a split AFTER the lake's
// newest bar, and that split re-bases the present key's bars of the lake's newest session: a window is the lake's when that
// comparison was MADE (a server answer of the present key sharing those bars) and agreed; otherwise the origin's, as before.
describe('W15 — a stopped publish: the lake answers where its newest session was proven against the present key', () => {
  const P = keyOf({ sym: 'ABC', tf: '5' })
  const K = winKey('ABC', '5', '2006-02-15')   // shares no bar with the present key: only the newest session can tell
  const hold = (h, rows, scale = 1) => h.registry.dispatch(P, { type: 'rest-full', key: P, gen: h.registry.getSnapshot(P).gen,
    payload: { ticker: 'ABC', tf: '5', bars: rows.map((b) => ({ ...b, o: b.o * scale, h: b.h * scale, l: b.l * scale, c: b.c * scale })) } })
  const mk = (asOf, nowIso) => {
    const src = fakeSource(M, { through: LAKE_THROUGH })
    const inner = src.loadIndex
    src.loadIndex = vi.fn(async (sym) => ({ ...(await inner(sym)), splits_as_of: asOf }))
    const o = originOf(M)
    return { o, h: net({ request: o.request, history: createHistoryFeed({ source: src, now: () => Date.parse(nowIso) }) }) }
  }
  const STOPPED = ['2006-03-30', '2006-05-01T15:00:00Z']   // the stamp current for the lake's newest bar, the clock weeks past it
  it('the present key\'s server answer shares the lake\'s newest session and agrees: the lake, no /api/bars', async () => {
    const { o, h } = mk(...STOPPED)
    hold(h, M.ABC[5].slice(-300))
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('lake')
    expect(o.urls).toEqual([])
    expect(ohlcv(h.registry.peek(K).bars)).toEqual(originTo(M.ABC[5], '2006-02-15', h.registry.peek(K).bars.length))
  })
  it('a 2-for-1 after the lake\'s newest bar (the present key\'s shared bars at half): the origin', async () => {
    const { h } = mk(...STOPPED)
    hold(h, M.ABC[5].slice(-300), 0.5)
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('origin')
  })
  it('the present key shares NO bar with the lake\'s newest session (the check passed vacuously): the origin', async () => {
    const { h } = mk(...STOPPED)
    hold(h, M.ABC[5].filter((b) => b.t > LAKE_THROUGH))
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('origin')
  })
  it('no present key held: the origin (F-C stands)', async () => {
    const { o, h } = mk(...STOPPED)
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('origin')
    expect(o.urls.length).toBe(1)
  })
  it('a split table lagging the lake\'s OWN newest bar stays the origin\'s, even with the newest session proven', async () => {
    const { h } = mk('2006-03-01', '2006-03-31T20:00:00Z')
    hold(h, M.ABC[5].slice(-300))
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('origin')
  })
  it('CONTROL: a fresh publish with the same present key: the lake', async () => {
    const { h } = mk('2006-03-30', '2006-03-31T20:00:00Z')
    hold(h, M.ABC[5].slice(-300))
    h.network.start(K)
    await h.run()
    expect(h.network.windowSource(K)).toBe('lake')
  })
})

describe('W14 — review of #2986 round 4: a chart joining a warm (F-E), an unknown newest session (F-F), the deepening, the ceiling on abort', () => {
  const fire = async (h, ms) => { const i = h.timers.findIndex((t) => t.ms === ms); if (i < 0) return false; const [t] = h.timers.splice(i, 1); t.fn(); await h.flush(); return true }
  const stalled = (market, opts) => { const s = fakeSource(market, opts); s.loadIndex = vi.fn(() => new Promise(() => {})); return s }
  function gatedLake(market, opts) {
    const source = fakeSource(market, opts)
    let open
    const gate = new Promise((r) => { open = r })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
    return { source, open }
  }
  function gatedOrigin(market) {
    const pend = []
    const request = vi.fn((url, opts) => new Promise((resolve, reject) => {
      opts?.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      const q = parseUrl(url)
      pend.push({ url, q, go: (shape = (b) => b, extra = {}) => resolve({ ticker: q.sym, tf: q.tf, bars: shape(originTo(market[q.sym][q.tf], q.to, q.bars)), ...extra }) })
    }))
    return { request, pend }
  }

  it('(F-E) a chart that joins a warm still reading a STALLED lake races from that moment: head start, then the origin lands', async () => {
    const { WINDOW_LAKE_HEAD_START_MS } = await import('./network')
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: stalled(M, { through: LAKE_THROUGH }) }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.fetchOnce(K, { priority: 'background', warm: true })   // the date warm / a neighbour warm
    await h.flush()
    expect(o.urls).toEqual([])
    h.network.start(K)                                               // the chart joins it
    await h.run()
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_HEAD_START_MS), 'the race\'s head start').toBe(true)
    await fire(h, WINDOW_LAKE_HEAD_START_MS)
    expect(o.urls.length).toBe(1)
    expect(o.urls[0], 'the chart never rides a shed-able warm').not.toMatch(/[?&]warm=1(?:&|$)/)
    expect(h.network.answered(K)).toBe(true)
    expect(h.network.windowSource(K)).toBe('origin')
  })

  it('(review of #4672) a warm\'s pieces are nobody\'s; from the moment a chart joins it they are waited on, and the lane is told', async () => {
    const src = fakeSource(M, { through: LAKE_THROUGH })
    src.loadBars = vi.fn(() => new Promise(() => {}))
    const raise = (src.raise = vi.fn())
    const h = net({ request: originOf(M).request, history: createHistoryFeed({ source: src }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.fetchOnce(K, { priority: 'background', warm: true })
    await h.flush()
    const use = src.loadBars.mock.calls[0][2]
    expect([use.wanted(), use.rank()]).toEqual([false, 2])
    h.network.start(K)
    await h.run()
    expect([use.wanted(), use.rank()]).toEqual([true, 1])
    expect(raise).toHaveBeenCalled()
  })

  it('(F-E, 2026-12-10) ...and the origin is asked at the rank of the chart, not of the warm: a lake that stalls, one that is short', async () => {
    const { WINDOW_LAKE_HEAD_START_MS } = await import('./network')
    for (const [name, join] of [['a chart', (h, K) => h.network.start(K)], ['a switch', (h, K) => { h.network.fetchOnce(K, { priority: 'visible' }) }], ['CONTROL nobody', () => {}]]) {
      const o = originOf(M)
      const ranks = []
      const short = fakeSource(M, { through: etMidnightEpoch('2006-01-04') })   // the lake ends long before the date: refused
      let open
      const gate = new Promise((r) => { open = r })
      const inner = short.loadIndex
      short.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
      const h = net({ request: (u, opts) => { ranks.push(opts.priority); return o.request(u, opts) }, history: createHistoryFeed({ source: short }) })
      const K = winKey('ABC', '5', '2006-02-15')
      h.registry.acquire(K)
      h.network.fetchOnce(K, { priority: 'background', warm: true })
      await h.flush()
      join(h, K)
      if (h.timers.length) await h.run()
      open()
      await h.flush()
      if (h.timers.some((t) => t.ms === WINDOW_LAKE_HEAD_START_MS)) await fire(h, WINDOW_LAKE_HEAD_START_MS)
      await h.flush()
      expect(ranks, name).toEqual([name.startsWith('CONTROL') ? 'background' : 'visible'])
    }
  })

  it('(F-F) the newest session not known in time (NEWEST_SESSION_MAX_MS), the present key held after an unapplied split: the origin', async () => {
    const { NEWEST_SESSION_MAX_MS } = await import('./historyFeed')
    expect(NEWEST_SESSION_MAX_MS).toBeLessThanOrEqual(1000)
    const src = fakeSource(M, { through: LAKE_THROUGH })
    const inner = src.loadBars
    src.loadBars = vi.fn((sym, tf, q) => (q.to > etMidnightEpoch('2006-03-01') ? new Promise(() => {}) : inner(sym, tf, q)))   // the newest read stalls
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: src }) })
    const P = keyOf({ sym: 'ABC', tf: '5' })
    h.registry.dispatch(P, { type: 'rest-full', key: P, gen: h.registry.getSnapshot(P).gen,
      payload: { ticker: 'ABC', tf: '5', bars: M.ABC[5].slice(-300).map((b) => ({ ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 })) } })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await new Promise((r) => setTimeout(r, NEWEST_SESSION_MAX_MS + 150))
    await h.flush()
    expect(o.urls.length, 'an unchecked basis is the origin\'s').toBe(1)
    expect(h.network.windowSource(K)).toBe('origin')
  }, 10_000)

  it('the deepening: the origin landed short at the ceiling; the lake settling whole later adds ONLY older rows, once', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS } = await import('./network')
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await fire(h, WINDOW_LAKE_HEAD_START_MS)
    const asked = o.pend[0].q.bars
    o.pend[0].go((b) => b.slice(-738))
    await h.flush()
    await fire(h, WINDOW_LAKE_MAX_WAIT_MS)
    const first = h.registry.peek(K).bars
    expect(first.length, 'one visible draw: the origin\'s rows').toBe(738)
    open()
    await h.flush()
    expect(h.registry.peek(K).bars, 'nothing lands by itself: a zoomed-out view would see the empty left area fill').toBe(first)
    h.network.scrollBack(K)                                   // the member scrolls back
    await h.flush()
    const after = h.registry.peek(K).bars
    expect(after.length, 'the kept lake rows join on the scroll').toBe(asked)
    expect(after.at(-1).t, 'the newest bar did not move').toBe(first.at(-1).t)
    expect(after.slice(-738).map((b) => b.t)).toEqual(first.map((b) => b.t))
    expect(o.pend.length, 'in place of an origin ask (L2)').toBe(1)
  })
  it('(F-H) the entry reset (a basis change bumps its life) before the scroll: the kept lake rows land nothing', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS } = await import('./network')
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await fire(h, WINDOW_LAKE_HEAD_START_MS)
    const asked = o.pend[0].q.bars
    o.pend[0].go((b) => b.slice(-738))
    await h.flush()
    await fire(h, WINDOW_LAKE_MAX_WAIT_MS)
    open()
    await h.flush()
    h.registry.invalidate(K, 'adj_basis')
    h.network.scrollBack(K)
    await h.flush()
    expect(h.registry.peek(K)?.bars?.length ?? 0, "the old life's lake rows never land in the new one").not.toBe(asked)
  })
  // (the X14 survivor, after #2986) the case the reset rail could not see: the NEW life has rows of its own before the
  // scroll. The kept lake rows belong to the old life and must land nothing in it (the gen check, not the empty guard).
  it('(F-H) a new life holding its own rows before the scroll: the old life\'s kept lake rows land nothing', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS } = await import('./network')
    const { source, open } = gatedLake(M, { through: LAKE_THROUGH })
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    await fire(h, WINDOW_LAKE_HEAD_START_MS)
    o.pend[0].go((b) => b.slice(-738))
    await h.flush()
    await fire(h, WINDOW_LAKE_MAX_WAIT_MS)
    open()
    await h.flush()                                           // the whole lake window is kept for the old life
    h.registry.invalidate(K, 'adj_basis')                     // a new life...
    const fresh = originTo(M.ABC[5], '2006-02-15', 300)
    h.registry.dispatch(K, { type: 'rest-full', key: K, gen: h.registry.getSnapshot(K).gen, payload: { ticker: 'ABC', tf: '5', bars: fresh } })
    expect(h.registry.peek(K).bars.length, 'non-vacuity: the new life holds rows').toBe(300)
    h.network.scrollBack(K)                                   // ...and the member scrolls
    await h.flush()
    expect(h.registry.peek(K).bars.length, "the old life's lake rows never join the new life").toBe(300)
  })
  it('(F-G) the newest-session read FAILS (an R2 error), the present key held after a split: the origin', async () => {
    const src = fakeSource(M, { through: LAKE_THROUGH })
    const inner = src.loadBars
    src.loadBars = vi.fn((sym, tf, q) => (q.to > etMidnightEpoch('2006-03-01') ? Promise.reject(Object.assign(new Error('r2 503'), { status: 503 })) : inner(sym, tf, q)))
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: src }) })
    const P = keyOf({ sym: 'ABC', tf: '5' })
    h.registry.dispatch(P, { type: 'rest-full', key: P, gen: h.registry.getSnapshot(P).gen,
      payload: { ticker: 'ABC', tf: '5', bars: M.ABC[5].slice(-300).map((b) => ({ ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 })) } })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    expect(o.urls.length, 'a failed check is no pass').toBe(1)
    expect(h.network.windowSource(K)).toBe('origin')
  })

  it('(LOW) the ceiling\'s timer goes with the caller\'s abort', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS } = await import('./network')
    const o = gatedOrigin(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: stalled(M, { through: LAKE_THROUGH }) }) })
    const K = winKey('ABC', '5', '2006-02-15')
    const ac = new AbortController()
    h.network.fetchOnce(K, { priority: 'visible', signal: ac.signal })
    await h.flush()
    await fire(h, WINDOW_LAKE_HEAD_START_MS)
    o.pend[0].go((b) => b.slice(-738))
    await h.flush()
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_MAX_WAIT_MS)).toBe(true)
    ac.abort()
    await h.flush()
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_MAX_WAIT_MS), 'no timer outlives the abort').toBe(false)
  })
})

// ⭐ (2026-12-26) THE DATES SWEEPS' #1 MISS, "date-window(lake/rows-back-short)", 7 nights running: a young listing's window
// is SHORT of the rows asked by right (FTBD 60m at 2024-08-26: 1,164 of 4,000, first trade 2023-01-26), the lake held every
// one of them in tens of ms, and the read waited 0.3-3.5 s on the origin's cold `to=` for the same rows. Rows that begin on
// the symbol's FIRST TRADE DAY (the server's final statement, `history_from_first_trade`) are the whole series before the
// date: they land at once, in ONE draw, and the origin is never asked. Anything short of that proof waits as before.
describe('W16 — a young listing\'s short window is whole when its rows begin on the first trade day', () => {
  const LIST_ISO = '2006-03-01'
  const young = M.ABC[5].filter((b) => b.t >= etMidnightEpoch(LIST_ISO))
  const Y = { ABC: { 5: young } }
  const ISO = '2006-03-03'   // three sessions after the listing: shorter than any window's ask
  const listed = (over = {}) => (sym) => (sym === 'ABC' ? { list_date: LIST_ISO, first_trade_date: LIST_ISO, first_trade_final: true, history_from_first_trade: true, ...over } : null)
  function gatedOrigin(market) {
    const pend = []
    const request = vi.fn((url, opts) => new Promise((resolve, reject) => {
      opts?.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      const q = parseUrl(url)
      pend.push({ url, q, go: () => resolve({ ticker: q.sym, tf: q.tf, bars: originTo(market[q.sym][q.tf], q.to, q.bars) }) })
    }))
    return { request, pend }
  }
  const draws = (h, K) => { const seen = []; h.registry.subscribe(K, () => { const b = h.registry.peek(K)?.bars; if (b?.length && seen.at(-1) !== b) seen.push(b) }); return seen }
  /** a chart's own read of the window: what landed before any origin answer, and what was asked */
  const chartRead = async (listingOf, { lake = Y } = {}) => {
    const o = gatedOrigin(Y)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(lake, { through: LAKE_THROUGH }) }), listingOf })
    const K = winKey('ABC', '5', ISO)
    const seen = draws(h, K)
    h.network.start(K)
    await h.run()
    return { h, o, K, seen, landed: h.registry.peek(K)?.restSeen === true }
  }

  it('the chart\'s read lands the lake\'s rows at once, every row to the date, in one draw: the origin is never asked', async () => {
    const { h, o, K, seen, landed } = await chartRead(listed())
    expect(landed, 'landed with no origin answer').toBe(true)
    expect(o.pend.length, 'no /api/bars?to= asked').toBe(0)
    expect(h.network.windowSource(K)).toBe('lake')
    const want = originTo(young, ISO, 100000)
    expect(want.length, 'NON-VACUITY: short of any ask (W11: an ask is over 768)').toBeLessThan(768)
    expect(ohlcv(h.registry.peek(K).bars)).toEqual(want)
    expect(seen.length, 'one draw').toBe(1)
    expect(h.network.filling(K)).toBe(false)
  })
  it('a warm (the date box\'s read-ahead) lands it the same way: no origin ask', async () => {
    const o = originOf(Y)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(Y, { through: LAKE_THROUGH }) }), listingOf: listed() })
    const K = winKey('ABC', '5', ISO)
    await h.network.fetchOnce(K, { priority: 'background', warm: true })
    expect(o.urls, 'no /api/bars').toEqual([])
    expect(h.network.windowSource(K)).toBe('lake')
    expect(ohlcv(h.registry.peek(K).bars)).toEqual(originTo(young, ISO, 100000))
  })
  for (const [name, listingOf] of [
    ['CONTROL no listing kept', undefined],
    ['a first trade day other than the first row\'s (the lake starts later than the listing)', listed({ first_trade_date: '2006-02-20' })],
    ['a listing not FINAL', listed({ first_trade_final: false })],
    ['no statement that the history starts on the first trade day', listed({ history_from_first_trade: false })],
    ['the statement absent (an older server)', listed({ history_from_first_trade: undefined })],
    ['a listing reader that throws', () => { throw new Error('storage') }],
  ]) {
    it(`⛔ ${name}: the short lake waits for the origin, as before`, async () => {
      const { o, landed } = await chartRead(listingOf)
      expect(landed, 'nothing landed before the origin answered').toBe(false)
      expect(o.pend.length, 'the origin asked').toBe(1)
    })
  }
  it('⛔ a lake that starts LATER than the first trade day (rows missing at its start) waits for the origin', async () => {
    const late = { ABC: { 5: young.filter((b) => b.t >= etMidnightEpoch('2006-03-02')) } }
    const { o, landed } = await chartRead(listed(), { lake: late })
    expect(landed).toBe(false)
    expect(o.pend.length).toBe(1)
  })
  it('⛔ a lake read NOT stated complete (a piece it did not read) waits for the origin, the listing notwithstanding', async () => {
    const o = gatedOrigin(Y)
    const feed = createHistoryFeed({ source: fakeSource(Y, { through: LAKE_THROUGH }) })
    const history = { ...feed, windowBars: async (...a) => { const got = await feed.windowBars(...a); if (!got) return got; const { complete, ...rest } = got; return rest } }
    const h = net({ request: o.request, history, listingOf: listed() })
    const K = winKey('ABC', '5', ISO)
    h.network.start(K)
    await h.run()
    expect(h.registry.peek(K)?.restSeen === true).toBe(false)
    expect(o.pend.length).toBe(1)
  })
  it('⛔ CONTROL a WHOLE lake window is untouched by the listing (it lands as it always did)', async () => {
    const o = originOf(M)
    const h = net({ request: o.request, history: createHistoryFeed({ source: fakeSource(M, { through: LAKE_THROUGH }) }), listingOf: listed({ first_trade_date: '2006-01-02' }) })
    const K = winKey('ABC', '5', '2006-02-15')
    h.network.start(K)
    await h.run()
    expect(o.urls).toEqual([])
    expect(h.network.windowSource(K)).toBe('lake')
  })

  it('⛔ (review of #6552, item 4) a lake read whose pieces skip a calendar period (`contiguous` not stated) waits for the origin', async () => {
    const o = gatedOrigin(Y)
    const feed = createHistoryFeed({ source: fakeSource(Y, { through: LAKE_THROUGH }) })
    const history = { ...feed, windowBars: async (...a) => { const got = await feed.windowBars(...a); if (!got) return got; const { contiguous, ...rest } = got; return rest } }
    const h = net({ request: o.request, history, listingOf: listed() })
    const K = winKey('ABC', '5', ISO)
    h.network.start(K)
    await h.run()
    expect(h.registry.peek(K)?.restSeen === true).toBe(false)
    expect(o.pend.length).toBe(1)
  })
  it('(review of #6552, item 2) the first trade day is the ET day: a first row at 19:00 ET (the next day in UTC) still proves it', async () => {
    const late = young.filter((b) => b.t >= etMidnightEpoch(LIST_ISO) + 19 * 3600)
    expect(new Date(late[0].t * 1000).toISOString().slice(0, 10), 'NON-VACUITY: the UTC day is the next one').toBe('2006-03-02')
    const { h, o, K, landed } = await chartRead(listed(), { lake: { ABC: { 5: late } } })
    expect(landed, 'landed on the ET day').toBe(true)
    expect(o.pend.length).toBe(0)
    expect(h.registry.peek(K).bars[0].t).toBe(late[0].t)
    // and the mirror: a listing stated for the UTC day is not the first row's day
    const m = await chartRead(listed({ first_trade_date: '2006-03-02' }), { lake: { ABC: { 5: late } } })
    expect(m.landed).toBe(false)
  })
  it('(review of #6552, item 3) the race: an origin that answers SHORT first, the proven lake after it, inside the ceiling: the lake lands once', async () => {
    const { WINDOW_LAKE_HEAD_START_MS, WINDOW_LAKE_MAX_WAIT_MS } = await import('./network')
    const source = fakeSource(Y, { through: LAKE_THROUGH })
    let open
    const gate = new Promise((r) => { open = r })
    const inner = source.loadIndex
    source.loadIndex = vi.fn(async (sym) => { await gate; return inner(sym) })
    const o = gatedOrigin(Y)
    const h = net({ request: o.request, history: createHistoryFeed({ source }), listingOf: listed() })
    const K = winKey('ABC', '5', ISO)
    const seen = draws(h, K)
    h.network.start(K)
    await h.run()
    const i = h.timers.findIndex((t) => t.ms === WINDOW_LAKE_HEAD_START_MS)
    expect(i, 'the head start').toBeGreaterThanOrEqual(0)
    const [hs] = h.timers.splice(i, 1); hs.fn(); await h.flush()
    expect(o.pend.length, 'the origin asked beside the slow lake').toBe(1)
    const want = originTo(young, ISO, 100000)
    o.pend[0].go()   // (its `to=` answer: SHORT of the asked rows, as the series is)
    await h.flush()
    expect(h.registry.peek(K)?.restSeen ?? false, 'the short origin waits for the lake (the ceiling)').toBe(false)
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_MAX_WAIT_MS)).toBe(true)
    open()
    await h.flush()
    expect(h.network.windowSource(K)).toBe('lake')
    expect(ohlcv(h.registry.peek(K).bars)).toEqual(want)
    expect(seen.length, 'one draw').toBe(1)
    expect(h.timers.some((t) => t.ms === WINDOW_LAKE_MAX_WAIT_MS), 'the ceiling went with the lake').toBe(false)
  })
  // the held rows (`_windowFromHeld`): the present key holds the young series from its first row, no `series_from` stated
  it('the present key\'s rows that begin on the first trade day answer the window: no /api/bars, no lake read', async () => {
    const NOON = Date.UTC(2026, 10, 24, 17)
    const go = async (listingOf) => {
      const origin = originOf(Y)
      const request = vi.fn(async (url) => (url.includes('to=') ? origin.request(url) : { ticker: 'ABC', tf: '5', bars: young }))
      const source = fakeSource(Y, { through: LAKE_THROUGH })
      const n = net({ request, history: createHistoryFeed({ source }), now: () => NOON, listingOf })
      await n.network.fetchOnce(keyOf({ sym: 'ABC', tf: '5' }), { priority: 'visible', depth: 12000 })
      source.reads = 0
      const asked = request.mock.calls.length
      const K = winKey('ABC', '5', '2006-03-10')
      await n.network.fetchOnce(K, { priority: 'visible', depth: 2000 })
      return { from: n.network.windowSource(K), asks: request.mock.calls.length - asked, reads: source.reads, bars: ohlcv(n.registry.peek(K)?.bars ?? []) }
    }
    const g = await go(listed())
    expect(g).toMatchObject({ from: 'held', asks: 0, reads: 0 })
    const cut = windowEndOf(viewWindowOfDate('2006-03-10', '5').to)
    const want = keepRthBars(young).filter((b) => b.t <= cut)
    expect(want.length, 'NON-VACUITY: fewer than the 813 a 2,000-row answer draws').toBeLessThan(813)
    expect(g.bars).toEqual(ohlcv(want))
    expect((await go(undefined)).from, 'CONTROL no listing kept: refused (rows-back-short), as before').not.toBe('held')
    expect((await go(listed({ first_trade_date: '2006-02-28' }))).from, 'another first trade day').not.toBe('held')
    // (review of #6552, item 3) the held path takes the same proof, and refuses the same way
    expect((await go(listed({ first_trade_final: false }))).from, 'a listing not FINAL').not.toBe('held')
    expect((await go(listed({ history_from_first_trade: false }))).from, 'the history said NOT to start on the first trade day').not.toBe('held')
    expect((await go(listed({ history_from_first_trade: undefined }))).from, 'no statement').not.toBe('held')
  })
})

describe('W17 — historyFeed windowBars says when a short window is ALL the lake holds before the date (`complete`)', () => {
  it('(review of #6552, item 4) `contiguous`: no calendar period skipped between the pieces read; a skipped quarter is a hole', async () => {
    const whole = { ABC: { 5: makeSeries(21, 5, '2005-12-27', '2006-01-05') } }                // 2005Q4, 2006Q1
    const holed = { ABC: { 5: [...makeSeries(21, 5, '2005-07-05', '2005-07-08'), ...makeSeries(22, 5, '2006-01-03', '2006-01-05')] } }   // 2005Q3, 2006Q1
    const read = (m) => createHistoryFeed({ source: fakeSource(m) }).windowBars(winKey('ABC', '5', '2006-01-05'), { bars: 50000 })
    const a = await read(whole)
    expect(a).toMatchObject({ complete: true, contiguous: true })
    const b = await read(holed)
    expect(b.complete, 'every piece the index names was read').toBe(true)
    expect(b.contiguous, '2005Q4 has no piece: not proven').toBeUndefined()
  })
  it('periodsContiguous / periodOrdinal: FORMAT.md\'s three calendars, one at a time', async () => {
    const { periodsContiguous, periodOrdinal } = await import('./historyFeed')
    const P = (...ps) => ps.map((period) => ({ period }))
    expect(periodsContiguous(P('2025-11', '2025-12', '2026-01'))).toBe(true)
    expect(periodsContiguous(P('2025Q4', '2026Q1'))).toBe(true)
    expect(periodsContiguous(P('2024', '2025', '2026'))).toBe(true)
    expect(periodsContiguous(P('2026'))).toBe(true)
    expect(periodsContiguous(P('2025-11', '2026-01')), 'a month skipped').toBe(false)
    expect(periodsContiguous(P('2025Q2', '2025Q4')), 'a quarter skipped').toBe(false)
    expect(periodsContiguous(P('2024', '2026')), 'a year skipped').toBe(false)
    expect(periodsContiguous(P('2025', '2025')), 'the same period twice (a stitched predecessor)').toBe(false)
    expect(periodsContiguous(P('2025Q4', '2026-01')), 'two calendars').toBe(false)
    expect(periodsContiguous(P('2026-Q1')), 'a name it cannot read').toBe(false)
    expect(periodsContiguous([])).toBe(false)
    expect(periodOrdinal('2026-13')).toBe(null)
  })
  const young = M.ABC[5].filter((b) => b.t >= etMidnightEpoch('2006-03-01'))
  it('short, every piece read: complete; whole: not stamped', async () => {
    const feed = createHistoryFeed({ source: fakeSource({ ABC: { 5: young } }, { through: LAKE_THROUGH }) })
    const short = await feed.windowBars(winKey('ABC', '5', '2006-03-03'), { bars: 5000 })
    expect(short.bars.length).toBeLessThan(5000)
    expect(short.complete).toBe(true)
    const whole = await feed.windowBars(winKey('ABC', '5', '2006-03-30'), { bars: 500 })
    expect(whole.bars.length).toBe(500)
    expect(whole.complete).toBeUndefined()
  })
  it('⛔ an older piece that comes back EMPTY (a deficit pass that read nothing): not complete', async () => {
    const two = { ABC: { 5: makeSeries(9, 5, '2005-12-01', '2006-01-31') } }   // two pieces: 2005Q4, 2006Q1
    const src = fakeSource(two)
    const inner = src.loadBars
    const innerIdx = src.loadIndex
    // an index that over-counts the newest piece, so the first pass takes it alone and a deficit pass reads the older one
    src.loadIndex = vi.fn(async (sym) => { const ix = await innerIdx(sym); return { ...ix, series: { 5: { ...ix.series[5], '2006Q1': { ...ix.series[5]['2006Q1'], bars: 10000000 } } } } })
    const run = async (emptyOlder) => {
      let n = 0
      const empty = { t: new Float64Array(0), o: new Float64Array(0), h: new Float64Array(0), l: new Float64Array(0), c: new Float64Array(0), v: new Float64Array(0) }
      src.loadBars = vi.fn(async (...a) => (++n > 1 && emptyOlder ? empty : inner(...a)))
      const got = await createHistoryFeed({ source: src }).windowBars(winKey('ABC', '5', '2006-01-10'), { bars: 50000 })
      return { got, passes: n }
    }
    const ok = await run(false)
    expect(ok.passes, 'NON-VACUITY: a deficit pass ran').toBe(2)
    expect(ok.got.complete, 'CONTROL both pieces read').toBe(true)
    const bad = await run(true)
    expect(bad.got.bars.length).toBeGreaterThan(0)
    expect(bad.got.complete, 'a pass that read nothing is no proof').toBeUndefined()
  })
  it('⛔ the deficit passes\' cap spent with older pieces left: not complete', async () => {
    // an index that over-counts every piece, so each pass takes ONE (the first two: the cutoff's piece counts a share): 9 pieces fit the 8 passes, 10 do not
    const go = async (from) => {
      const src = fakeSource({ ABC: { 5: makeSeries(13, 5, from, '2006-03-31') } })
      const innerIdx = src.loadIndex
      src.loadIndex = vi.fn(async (sym) => { const ix = await innerIdx(sym); const s5 = {}; for (const [k, e] of Object.entries(ix.series[5])) s5[k] = { ...e, bars: 10000000 }; return { ...ix, series: { 5: s5 } } })
      const got = await createHistoryFeed({ source: src }).windowBars(winKey('ABC', '5', '2006-03-30'), { bars: 10000000 })
      return { got, reads: src.loadBars.mock.calls.length }
    }
    const eight = await go('2004-01-02')
    expect(eight.reads, 'NON-VACUITY: one piece a pass').toBe(8)
    expect(eight.got.complete, 'CONTROL 9 pieces, 8 passes: every piece read').toBe(true)
    const nine = await go('2003-10-01')
    expect(nine.reads).toBe(8)
    expect(nine.got.complete, 'the oldest piece never read').toBeUndefined()
  })
})
