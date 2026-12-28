// ⚡ A DATED WINDOW LANDS THE ROWS ITS VIEW DRAWS (2026-12-26, the cloud A/A rig's R4: a date jump read 18-19k rows for a
// regular-hours view drawing ~7,100 bars and merged every one of them on the main thread before the paint). A view that asks
// by its drawn rows (coverRows windowDrawnRows) lands only the newest rows holding them (network `_trimWindow`,
// windowTrim.windowKeepFrom). Rails, each against TODAY'S FULL READ of the same window (the same ask without `drawn`):
//   T1  the first-paint contract: the rows landed are a SUFFIX of the full read, and every row the view draws (its width
//       plus the averages' lookback, paintLog rowsLeftOfDate) is the full read's own, bar for bar: on a thin 1m name (all
//       regular hours), a busy 5m name (04:00-20:00) and a 60m regular-session grid;
//   T2  and it lands ONCE: one change of the window's rows, no second read;
//   T3  nothing is cut where nothing may be: an extended-hours ask, an ask that names rows (a replay's 4,000), an answer
//       holding fewer drawn rows than the view needs, a narrow view;
//   T4  the store counts the trimmed rows as the read they stand for: the same ask again reads nothing (store.ensure);
//   T5  windowKeepFrom / windowDrawnRows, pure.
// (review of #6571)
//   T6  F1 the chart's studies' lookback: a year-anchored AVWAP on a 60m grid lands whole (its line the whole read's); a
//       trimmed chart with a 200 SMA, a 20 EMA and a 300 EMA (whose reach passes the 400 rows) draws every visible value
//       of each as the whole read does; windowLookback's rules, failing closed;
//   T7  F3 a second, wider view on a key landed trimmed is read again; F7 the held rows stand only for asks of no more drawn
//       rows than they kept; F6 an answer the reducer folds after the count lands whole (the guard after the landing).
// (review of #6571 R2)
//   T8  R2-1 a view needing more drawn rows than a trimmed landing kept: the kept whole answer lands at once, in the same
//       task, with no read (widenWindow; a wider subscriber's start); evicted, the view reads again (store.ensure);
//       R2-2 while a wider view's rows are short and its read is owed or queued, nothingOlder never says nothing is coming.
// Synthetic prices only.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, WHOLE_KEPT_MAX } from './network'
import { createBarStore } from './index'
import { createHistoryFeed } from './historyFeed'
import { keyOf, STATUS } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { rowsLeftOfDate } from '../../components/chart/paintLog'
import { keepRthBars, drawnInRth } from '../../components/chart/barTime'
import { etMidnightEpoch } from '../historyLake/adjust'
import { windowReadRows, windowDrawnRows, COVER_ROWS, WINDOW_PAGE_DRAWN } from './coverRows'
import { windowKeepFrom, keptFellShort } from './windowTrim'
import { trimLookback, drawnWithLookback, pageWindowLookback, setChartLookback, NO_TRIM, DRAWN_LOOKBACK_ROWS, _resetChartLookbacksForTests } from './windowLookback'
import { historyLookbackOf } from '../../components/chart/historyLookback'
import { LOOKBACK_CASES, lookbackBase } from '../../components/chart/__fixtures__/historyLookback.cases'
import { VIEW_LOOKBACK_ROWS } from '../../components/chart/paintLog'
import { computeAVWAP } from '../../components/chart/indicators'
import { maSeries } from '../../components/chart/movingAverages'
import { RTH_VISIBLE_FRACTION } from '../../utils/barsBackfill'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

const isoAdd = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10) }
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay()
/** `tf`-minute bars every weekday from `from` to `to`: `hours` [start, end) in ET hours (9.5-16 regular, 4-20 extended);
 *  `thin`: only every `thin`-th extended-hours bar trades. */
function series(tf, from, to, { hours = [4, 20], thin = 1 } = {}) {
  const out = []
  let px = 40
  let k = 0
  for (let d = from; d <= to; d = isoAdd(d, 1)) {
    if (weekday(d) === 0 || weekday(d) === 6) continue
    const m0 = etMidnightEpoch(d)
    for (let t = m0 + hours[0] * 3600; t < m0 + hours[1] * 3600; t += tf * 60) {
      const rth = t >= m0 + 9.5 * 3600 && t < m0 + 16 * 3600
      if (!rth && (k++ % thin) !== 0) continue
      const o = px
      px = Math.max(1, Math.round((px + (((t / 60) % 13) - 6) * 0.01) * 100) / 100)
      out.push({ t, o, h: Math.max(o, px) + 0.05, l: Math.min(o, px) - 0.05, c: px, v: 100 + (out.length % 977) })
    }
  }
  return out
}
function periodOf(tf, t) {
  const d = new Date((t - 5 * 3600) * 1000).toISOString()
  const y = d.slice(0, 4), m = Number(d.slice(5, 7))
  if (tf === 1) return `${y}-${String(m).padStart(2, '0')}`
  if (tf === 5) return `${y}Q${Math.ceil(m / 3)}`
  return y
}
/** a lake over `rows` of one symbol and series (historyLake/source.js's answers); counts its loads */
function lake(sym, tf, rows) {
  const by = {}
  for (const b of rows) (by[periodOf(tf, b.t)] ||= []).push(b)
  const periods = {}
  for (const [p, rs] of Object.entries(by)) periods[p] = { first: rs[0].t, last: rs.at(-1).t, bars: rs.length, crc: 1, off: 0, bytes: 10 }
  const col = (rs, k) => Float64Array.from(rs, (b) => b[k])
  const src = {
    loads: 0,
    loadIndex: vi.fn(async (s) => (s === sym ? { symbol: sym, splits: [], series: { [String(tf)]: periods } } : null)),
    loadBars: vi.fn(async (s, _tf, { from, to }) => {
      src.loads++
      const rs = rows.filter((b) => b.t >= from && b.t <= to)
      return { t: col(rs, 't'), o: col(rs, 'o'), h: col(rs, 'h'), l: col(rs, 'l'), c: col(rs, 'c'), v: col(rs, 'v'), n: col(rs, 'v') }
    }),
  }
  return src
}
/** THE ORIGIN'S `to=` RULE: the newest `bars` rows at or before 23:59:59 ET of the `to` date */
function originOf(rows) {
  return vi.fn(async (url) => {
    const u = new URL(url, 'http://x')
    const bars = Number(u.searchParams.get('bars'))
    const cutoff = etMidnightEpoch(isoAdd(u.searchParams.get('to'), 1)) - 1
    const at = rows.filter((b) => b.t <= cutoff)
    return { ticker: decodeURIComponent(u.pathname.split('/').pop()), tf: u.searchParams.get('tf'), bars: at.slice(Math.max(0, at.length - bars)) }
  })
}
function net(source, rows, { timers = false } = {}) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), frame: (fn) => fn() })
  // (the origin answers what the lake cannot: a window the lake answers whole never asks it, its head start never runs out)
  const request = originOf(rows)
  const network = createNetwork({
    registry, request, history: createHistoryFeed({ source }), idle: (fn) => { fn(); return () => {} },
    // (`timers`: a subscriber's loop runs, `start`'s read included)
    setTimer: timers ? (fn, ms) => setTimeout(fn, ms) : () => ({}), clearTimer: timers ? (h) => clearTimeout(h) : () => {},
    isHidden: () => false, onVisible: () => () => {},
  })
  return { registry, network, request }
}
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((res) => setTimeout(res, 0)) }
const ohlcv = (rows) => rows.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))

/** One window read of `sym` `tf` at `iso` for a view `width` bars across: `{ rows, changes, loads }`. `drawn` false: today's
 *  full read of the same window (the same depth, no drawn rows named). */
async function read({ sym = 'ABC', tf, rows, iso, width, drawn = true, session = 'rth', extended = false, plain = 0, lookback = null }) {
  const source = lake(sym, tf, rows)
  const { registry, network, request } = net(source, rows)
  const K = keyOf({ sym, tf: String(tf), session, window: viewWindowOfDate(iso, String(tf)) })
  const need = rowsLeftOfDate(width)
  const depth = windowReadRows(need, extended)
  // (`lookback`: the chart's drawing's reach, windowLookback trimLookback of historyLookbackOf, as the askers raise the drawn rows by it)
  const dr = !drawn ? 0 : lookback == null ? windowDrawnRows(need, extended) : drawnWithLookback(windowDrawnRows(need, extended), lookback)
  let changes = 0
  let last = null
  const off = registry.subscribe(K, (s) => { if (s.bars !== last) { last = s.bars; if (s.bars.length) changes++ } })
  if (plain > 0) network.fetchOnce(K, { priority: 'background', depth: plain, session })
  await network.fetchOnce(K, { priority: 'urgent', depth, session, ...(dr > 0 ? { drawn: dr } : {}) })
  await flush()
  off()
  return { rows: registry.peek(K)?.bars ?? [], changes, loads: source.loads, need, depth, drawn: dr, network, K, origin: request }
}
/** the rows a regular-hours view `need` rows deep draws (StockChart's view: keepRthBars, the newest `need`) */
const viewOf = (rows, need) => keepRthBars(rows).slice(-need)

const WIDE = 7119   // (the rig's median view across a 1m / 5m date jump, 2026-12-26)
const CASES = [
  { name: 'a thin 1m name (regular hours only)', tf: 1, rows: () => series(1, '2016-01-04', '2016-06-30', { hours: [9.5, 16] }), iso: '2016-06-15', width: WIDE },
  { name: 'a 5m name with a sparse extended session', tf: 5, rows: () => series(5, '2015-06-01', '2016-06-30', { thin: 6 }), iso: '2016-06-15', width: WIDE },
  { name: 'a busy 5m name (every extended bar)', tf: 5, rows: () => series(5, '2015-06-01', '2016-06-30'), iso: '2016-06-15', width: WIDE },
  { name: 'a 60m regular-session grid', tf: 60, rows: () => series(60, '2012-01-02', '2016-06-30', { hours: [9.5, 16] }), iso: '2016-06-15', width: 1849 },
]

describe('T1 — the first paint holds every row the view draws, the full read\'s own', () => {
  for (const cs of CASES) {
    it(cs.name, async () => {
      const rows = cs.rows()
      const full = await read({ ...cs, rows, drawn: false })
      const cut = await read({ ...cs, rows })
      expect(full.rows.length, 'today\'s read (the synthetic calendar keeps its holidays, which the store drops)').toBeGreaterThan(full.depth * 0.95)
      expect(cut.drawn).toBeGreaterThanOrEqual(cut.need)
      // a suffix of the full read
      const from = full.rows.length - cut.rows.length
      expect(from).toBeGreaterThanOrEqual(0)
      expect(ohlcv(cut.rows)).toEqual(ohlcv(full.rows.slice(from)))
      // every drawn row of the view (and every one of the `drawn` rows kept) is the full read's own
      expect(ohlcv(viewOf(cut.rows, cut.need))).toEqual(ohlcv(viewOf(full.rows, cut.need)))
      expect(keepRthBars(cut.rows).length).toBe(Math.min(cut.drawn, keepRthBars(full.rows).length))
      expect(viewOf(cut.rows, cut.need).length, 'the view is drawn as whole as the full read draws it').toBe(viewOf(full.rows, cut.need).length)
      // the newest row is the date's last, both ways
      expect(cut.rows.at(-1).t).toBe(full.rows.at(-1).t)
    })
  }
  it('cuts where the read over-reads, and not where a busy name\'s read is the view (the measured shares)', async () => {
    const got = {}
    for (const cs of CASES) {
      const rows = cs.rows()
      const full = await read({ ...cs, rows, drawn: false })
      const cut = await read({ ...cs, rows })
      got[cs.name] = { full: full.rows.length, cut: cut.rows.length }
    }
    const thin = got[CASES[0].name], sparse = got[CASES[1].name], busy = got[CASES[2].name], grid = got[CASES[3].name]
    expect(thin.cut, 'the thin 1m name: its 19,000 rows were all drawn').toBeLessThan(thin.full * 0.45)
    expect(grid.cut, 'the 60m grid: every row drawn').toBeLessThan(grid.full * 0.45)
    expect(sparse.cut).toBeLessThan(sparse.full * 0.8)
    expect(busy.cut, 'a busy name keeps about what it always landed').toBeGreaterThan(busy.full * 0.9)
  })
})

describe('T1b — the guard: rows the store refuses never leave the view short', () => {
  it('an answer whose rows the store folds (every row twice: the count took both) lands whole, in the same task', async () => {
    const cs = CASES[0]
    const rows = cs.rows()
    const twice = rows.flatMap((b) => [b, { ...b }])
    const full = await read({ ...cs, rows, drawn: false })
    const cut = await read({ ...cs, rows: twice })
    expect(ohlcv(viewOf(cut.rows, cut.need))).toEqual(ohlcv(viewOf(full.rows, cut.need)))
    expect(cut.rows.length, 'the whole answer landed').toBeGreaterThan(full.rows.length * 0.45)
    // (review of #6571, F6) refused before any landing: the chart never sees a short entry between two dispatches
    expect(cut.changes, 'one change seen by the chart').toBe(1)
  })
})

describe('T2 — it lands once', () => {
  it('one change of the window\'s rows, and the same rows asked again read nothing more', async () => {
    const cs = CASES[0]
    const cut = await read({ ...cs, rows: cs.rows() })
    expect(cut.changes).toBe(1)
    expect(cut.origin).not.toHaveBeenCalled()
  })
})

describe('T3 — nothing is cut where nothing may be', () => {
  const cs = CASES[0]
  it('an extended-hours view (it draws every row)', async () => {
    const rows = series(5, '2015-06-01', '2016-06-30', { thin: 6 })
    const full = await read({ tf: 5, rows, iso: '2016-06-15', width: WIDE, drawn: false, extended: true, session: 'eth' })
    const asked = await read({ tf: 5, rows, iso: '2016-06-15', width: WIDE, extended: true, session: 'eth' })
    expect(asked.drawn).toBe(0)
    expect(ohlcv(asked.rows)).toEqual(ohlcv(full.rows))
  })
  // (the record's session as the read takes it: an extended subscriber, or an extended one-shot ask in flight)
  for (const [label, ethFirst] of [['an extended one-shot ask in flight beside it', false], ['an extended subscriber holding the record', true]]) {
    it(`a regular-hours view whose record ${label} lands whole`, async () => {
      const rows = cs.rows()
      const source = lake('ABC', 1, rows)
      const { registry, network } = net(source, rows)
      const K = keyOf({ sym: 'ABC', tf: '1', session: 'rth', window: viewWindowOfDate(cs.iso, '1') })
      const need = rowsLeftOfDate(WIDE)
      const stop = ethFirst ? network.start(K, { session: 'eth', depth: windowReadRows(need, true) }) : null
      const rth = network.fetchOnce(K, { priority: 'urgent', depth: windowReadRows(need), session: 'rth', drawn: windowDrawnRows(need) })
      // (the extended view's own ask: every row it counts is drawn, windowReadRows(…, true))
      const eth = ethFirst ? null : network.fetchOnce(K, { priority: 'urgent', depth: windowReadRows(need, true), session: 'eth' })
      await rth
      await eth
      await flush()
      const full = await read({ ...cs, rows, drawn: false })
      expect(registry.peek(K).bars.length).toBe(full.rows.length)
      stop?.()
    })
  }
  // ⛔ (2026-12-26, coins) a coin's day is 24 hours (its session AVWAP reaches 1,440 1m rows), a US day's count is not its
  // own: its window always lands whole, the drawn rows named or not; the same ask of a US name trims (the control)
  it('a coin\'s window (and a foreign listing\'s) lands whole: never trimmed below its 24-hour reach', async () => {
    // (a thin coin: its rows outside US hours are sparse, so a US-hours count of the read finds the view's rows in it and cuts)
    const rows = series(1, '2016-01-04', '2016-06-30', { hours: [0, 24], thin: 20 })
    for (const sym of ['BTC-USD', 'ETHUSD', '7203.T']) for (const width of [WIDE, 2600]) {
      const full = await read({ sym, tf: 1, rows, iso: '2016-06-15', width, drawn: false })
      const asked = await read({ sym, tf: 1, rows, iso: '2016-06-15', width })
      expect(asked.drawn, sym).toBeGreaterThan(0)
      expect(ohlcv(asked.rows), `${sym} ${width}`).toEqual(ohlcv(full.rows))
    }
    // (the control on the same days, regular-hours rows: a US name's window is trimmed, T1)
    const usRows = series(1, '2016-05-02', '2016-06-30', { hours: [9.5, 16] })
    const us = await read({ sym: 'ABC', tf: 1, rows: usRows, iso: '2016-06-15', width: WIDE })
    const usFull = await read({ sym: 'ABC', tf: 1, rows: usRows, iso: '2016-06-15', width: WIDE, drawn: false })
    expect(us.rows.length, 'the control: a US name is trimmed').toBeLessThan(usFull.rows.length)
  })
  it('an ask that names rows (a replay\'s 4,000, a neighbour\'s warm) keeps that many whole rows', async () => {
    const full = await read({ ...cs, rows: cs.rows(), drawn: false })
    const cut = await read({ ...cs, rows: cs.rows() })
    const both = await read({ ...cs, rows: cs.rows(), plain: 12000 })
    // (12,000 rows of the answer, less the synthetic calendar's holiday rows the store drops)
    expect(both.rows.length).toBeGreaterThan(12000 - 3 * 390)
    expect(both.rows.length).toBeGreaterThan(cut.rows.length)
    expect(ohlcv(both.rows)).toEqual(ohlcv(full.rows.slice(-both.rows.length)))
  })
  it('an answer holding fewer drawn rows than the view needs lands whole (a young listing)', async () => {
    const rows = series(1, '2016-06-01', '2016-06-15', { hours: [9.5, 16] })   // 11 sessions: ~4,300 rows
    const full = await read({ ...cs, rows, drawn: false })
    const cut = await read({ ...cs, rows })
    expect(cut.rows.length).toBe(rows.length)
    expect(ohlcv(cut.rows)).toEqual(ohlcv(full.rows))
  })
  it('a narrow view (its read is not grossed up) names no drawn rows', () => {
    expect(windowDrawnRows(rowsLeftOfDate(200))).toBe(0)
    expect(windowDrawnRows(COVER_ROWS - 200 + WINDOW_PAGE_DRAWN)).toBe(0)
    expect(windowDrawnRows(COVER_ROWS - 200 + WINDOW_PAGE_DRAWN + 1)).toBeGreaterThan(0)
  })
})

describe('T4 — the store counts the trimmed rows as the read they stand for', () => {
  let fakeDb
  beforeAll(() => { fakeDb = installFakeIndexedDB() })
  beforeEach(() => { memClear(); fakeDb._clear(); localStorage.clear() })
  it('store.ensure of the same view again reads nothing', async () => {
    const cs = CASES[0]
    const source = lake('ABC', 1, cs.rows())
    const request = vi.fn(() => new Promise(() => {}))   // (the lake answers this window whole: the origin is never asked)
    const store = createBarStore({
      request, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: createHistoryFeed({ source }),
    })
    const K = keyOf({ sym: 'ABC', tf: '1', session: 'rth', window: viewWindowOfDate(cs.iso, '1') })
    const need = rowsLeftOfDate(WIDE)
    // (\`until\`: the synthetic window reads as UPDATING here; the rule under test is the depth's)
    const ask = { priority: 'background', warm: true, race: true, depth: windowReadRows(need), drawn: windowDrawnRows(need), until: [STATUS.UPDATING, STATUS.CONTEXT, STATUS.CURRENT, STATUS.UNAVAILABLE] }
    await store.ensure(K, ask)
    const held = store.peek(K).bars
    expect(held.length).toBeLessThan(ask.depth)
    expect(store.windowStands(K, ask.drawn)).toBe(ask.depth)
    // (review of #6571, F7) ...only for an ask of a view's drawn rows, no more than it kept
    expect(store.windowStands(K), 'an ask naming rows only').toBe(0)
    expect(store.windowStands(K, ask.drawn + 1), 'a wider view').toBe(0)
    const loads = source.loads
    const again = await store.ensure(K, ask)
    expect(source.loads, 'no second read').toBe(loads)
    expect(again.bars).toBe(held)
    // ...and a wider view's ask of the same key is read again, and lands its own drawn rows
    const wide = await store.ensure(K, { ...ask, drawn: ask.drawn + 500 })
    expect(keepRthBars(wide.bars).length).toBeGreaterThanOrEqual(ask.drawn + 500)
    // the rows change (another answer lands): they no longer stand for the read, and the same ask reads again
    const held2 = store.peek(K).bars
    expect(store.windowStands(K, ask.drawn + 500), 'NON-VACUITY: the wider landing stands for its read').toBe(ask.depth)
    store.registry.dispatch(K, { type: 'rest-full', key: K, gen: store.registry.getSnapshot(K).gen, payload: { ticker: 'ABC', tf: '1', bars: held2.map((b) => ({ ...b, c: b.c + 0.01, h: b.h + 0.01 })) } })
    expect(store.peek(K).bars).not.toBe(held2)
    expect(store.windowStands(K, ask.drawn)).toBe(0)
    // ...and an extended-hours ask of the same depth is not answered by the regular view's rows
    expect(request).not.toHaveBeenCalled()
    store.dispose?.()
  })
})

describe('T5 — the pure rules', () => {
  const isDrawn = (b) => b.d
  const rows = (pattern) => [...pattern].map((ch, i) => ({ t: i, d: ch === 'r' }))
  it('windowKeepFrom keeps the suffix from the drawn-th newest drawn row', () => {
    const b = rows('eerreerrerre')   // drawn at 2,3,6,7,9,10
    expect(windowKeepFrom(b, 2, 0, isDrawn)).toBe(9)
    expect(windowKeepFrom(b, 3, 0, isDrawn)).toBe(7)
    expect(windowKeepFrom(b, 6, 0, isDrawn), 'exactly all of them: only the extended rows before the oldest go').toBe(2)
    expect(windowKeepFrom(b, 7, 0, isDrawn), 'fewer than asked: kept whole').toBe(0)
    expect(windowKeepFrom(b, 2, 5, isDrawn), 'never fewer than `keep` whole rows').toBe(7)
    expect(windowKeepFrom(b, 0, 0, isDrawn)).toBe(0)
    expect(windowKeepFrom([], 3, 0, isDrawn)).toBe(0)
  })
  it('windowDrawnRows: at least the view\'s rows, a busy name\'s share of the read, for every wide view', () => {
    for (let r = COVER_ROWS - 200 + WINDOW_PAGE_DRAWN + 1; r < 40000; r += 37) {
      const d = windowDrawnRows(r)
      expect(d).toBeGreaterThanOrEqual(r)
      expect(d).toBe(Math.max(r, Math.ceil(windowReadRows(r) * RTH_VISIBLE_FRACTION)))
      expect(windowDrawnRows(r, true)).toBe(0)
    }
  })
  it('keptFellShort counts the kept suffix only, never rows held older than it (review of #6571, F6)', () => {
    const count = (rs, cap) => Math.min(cap, rs.filter((b) => b.d).length)
    const held = rows('rrrrrr')                                     // older rows the entry kept (t 0-5)
    const suffix = [...'rrerr'].map((ch, i) => ({ t: 10 + i, d: ch === 'r' }))
    expect(keptFellShort([...held, ...suffix], 10, 4, count)).toBe(false)
    expect(keptFellShort([...held, ...suffix], 10, 5, count), 'the suffix holds 4: short, whatever is older').toBe(true)
    expect(keptFellShort(suffix, 10, 5, count)).toBe(true)
    expect(keptFellShort(null, 10, 5, count)).toBe(false)
  })
  it('drawnInRth is the rule the trim counts by (the chart\'s own view)', () => {
    const m0 = etMidnightEpoch('2016-06-15')
    expect(drawnInRth({ t: m0 + 9.5 * 3600 })).toBe(true)
    expect(drawnInRth({ t: m0 + 8 * 3600 })).toBe(false)
  })
})

describe('T6 — the chart\'s studies\' lookback (review of #6571, F1; #6578 the one answer)', () => {
  /** the trim's lookback for settings `cs` (historyLookbackOf: null is NO_TRIM) */
  const lb = (cs, args = {}) => trimLookback(historyLookbackOf({ cs, ...args }))
  const avwap = (anchor) => ({ indicatorInstances: [{ instanceId: 'a', defId: 'avwap', inputs: { anchor } }] })
  it('a year-anchored AVWAP on a 60m grid: NO_TRIM, the first paint is the whole read and so is its line', async () => {
    const cs = CASES[3]
    const rows = cs.rows()
    const full = await read({ ...cs, rows, drawn: false })
    const lookback = lb(avwap('year'), { tf: '60', session: 'rth' })
    expect(lookback).toBe(NO_TRIM)
    const asked = await read({ ...cs, rows, lookback })
    expect(asked.drawn).toBe(NO_TRIM)
    expect(ohlcv(asked.rows)).toEqual(ohlcv(full.rows))
    const line = (r) => computeAVWAP(keepRthBars(r), 'year').slice(-cs.width)
    expect(line(asked.rows)).toEqual(line(full.rows))
    // CONTROL (the rail can fail): a session AVWAP on the same chart is trimmed, and the year's line on those rows differs
    const session = await read({ ...cs, rows, lookback: lb(avwap('session'), { tf: '60', session: 'rth' }) })
    expect(session.rows.length).toBeLessThan(full.rows.length * 0.5)
    expect(line(session.rows)).not.toEqual(line(full.rows))
  })
  it('a trimmed chart with a 200 SMA, a 20 EMA and a 300 EMA: every visible value of each is the whole read\'s', async () => {
    const cs = CASES[0]
    const rows = cs.rows()
    const full = await read({ ...cs, rows, drawn: false })
    const chart = { indicatorInstances: [{ instanceId: 'm', defId: 'movingAverage', inputs: { source: 'close', period: 300, maType: 'ema' } }] }
    const lookback = lb(chart, { overlays: [{ type: 'SMA', period: 200 }, { type: 'EMA', period: 20 }], tf: '1', session: 'rth' })
    expect(lookback, 'the 300 EMA: its seed and the rows to e^-12').toBe(2100)
    const cut = await read({ ...cs, rows, lookback })
    expect(cut.rows.length, 'NON-VACUITY: trimmed').toBeLessThan(full.rows.length * 0.6)
    expect(cut.drawn).toBe(windowDrawnRows(cut.need) + 2100 - DRAWN_LOOKBACK_ROWS)
    // (an average's seed weighs under e^-12 at its reach: equal far below a displayed digit; read 400 rows back, the 300
    // EMA's first visible values were off by ~1e-5)
    for (const [type, period] of [['sma', 200], ['ema', 20], ['ema', 300]]) {
      const vis = (r) => maSeries(type, keepRthBars(r).map((b) => b.c), period).slice(-cs.width)
      const a = vis(cut.rows), b = vis(full.rows)
      expect(a.length).toBe(b.length)
      for (let i = 0; i < b.length; i++) expect(a[i], `${type} ${period} at ${i}`).toBeCloseTo(b[i], 7)
    }
  })
  it('the trim\'s mapping: null is NO_TRIM, a reach past the 400 rows raises the drawn rows', () => {
    expect(trimLookback(null)).toBe(NO_TRIM)
    expect(trimLookback(undefined)).toBe(NO_TRIM)
    expect(trimLookback(NaN)).toBe(NO_TRIM)
    expect(trimLookback(252)).toBe(252)
    expect(drawnWithLookback(8000, NO_TRIM)).toBe(NO_TRIM)
    expect(drawnWithLookback(0, NO_TRIM), 'a narrow view of an unbounded chart: never trimmed by another view\'s drawn rows').toBe(NO_TRIM)
    expect(drawnWithLookback(8000, 200)).toBe(8000)
    expect(drawnWithLookback(8000, 600)).toBe(8200)
    expect(drawnWithLookback(0, 200)).toBe(0)
  })
  it('the page\'s lookback, per chart for the key read (review of #6578, F3): a 5m chart never bounds a 1m read', () => {
    _resetChartLookbacksForTests()
    expect(pageWindowLookback('1')).toBe(NO_TRIM)
    const at = (cs) => (tf, extended) => trimLookback(historyLookbackOf({ cs, tf, session: extended ? 'extended' : 'rth' }))
    const sess = { indicatorInstances: [{ instanceId: 'v', defId: 'avwap', inputs: { anchor: 'session' } }] }
    const a = setChartLookback('a', at(sess))                                     // a session AVWAP chart (on 5m)
    const b = setChartLookback('b', at({ indicatorInstances: [{ instanceId: 'm', defId: 'movingAverage', inputs: { period: 200, maType: 'sma' } }] }))
    expect(pageWindowLookback('5'), 'at 5m: the AVWAP\'s 78 rows, the SMA\'s 200').toBe(200)
    expect(pageWindowLookback('1'), 'a 1m read: the session AVWAP\'s 390, not the 5m 78').toBe(390)
    expect(pageWindowLookback('1', true), 'extended: the 04:00-20:00 day').toBe(960)
    // (a coin's chart names its 24-hour day, as StockChart does for a pair: `_pairId` -> 'allDay')
    const coin = setChartLookback('coin', (tf) => trimLookback(historyLookbackOf({ cs: sess, tf, session: 'allDay' })))
    expect(pageWindowLookback('1'), 'a coin chart on the page: its 1,440-row day').toBe(1440)
    coin()
    const c = setChartLookback('c', at({ indicatorInstances: [{ instanceId: 'y', defId: 'avwap', inputs: { anchor: 'year' } }] }))
    expect(pageWindowLookback('5')).toBe(NO_TRIM)
    c(); b()
    expect(pageWindowLookback('5')).toBe(78)
    setChartLookback('d', () => { throw new Error('x') })
    expect(pageWindowLookback('5'), 'a chart that cannot say').toBe(NO_TRIM)
    _resetChartLookbacksForTests(); a()
    expect(pageWindowLookback('5')).toBe(NO_TRIM)
  })
})

describe('T7 — later asks of a trimmed key (review of #6571, F3, F6)', () => {
  it('F3 a second, wider view joining a key landed trimmed is read again, and lands its own drawn rows', async () => {
    const cs = CASES[0]
    const rows = cs.rows()
    const source = lake('ABC', 1, rows)
    const { registry, network } = net(source, rows, { timers: true })
    const K = keyOf({ sym: 'ABC', tf: '1', session: 'rth', window: viewWindowOfDate(cs.iso, '1') })
    const narrow = rowsLeftOfDate(4000), wide = rowsLeftOfDate(WIDE)
    const stop1 = network.start(K, { session: 'rth', depth: windowReadRows(narrow), drawn: windowDrawnRows(narrow) })
    await flush()
    const first = registry.peek(K).bars
    expect(keepRthBars(first).length, 'NON-VACUITY: landed trimmed for the narrow view').toBe(windowDrawnRows(narrow))
    const stop2 = network.start(K, { session: 'rth', depth: windowReadRows(wide), drawn: windowDrawnRows(wide) })
    await flush()
    expect(keepRthBars(registry.peek(K).bars).length).toBeGreaterThanOrEqual(windowDrawnRows(wide))
    // CONTROL: a view no wider reads nothing more
    const held = registry.peek(K).bars
    const stop3 = network.start(K, { session: 'rth', depth: windowReadRows(narrow), drawn: windowDrawnRows(narrow) })
    await flush()
    expect(registry.peek(K).bars).toBe(held)
    stop3(); stop2(); stop1()
  })
  it('F6 an answer the reducer folds after the count (every bar has an off-grid twin) lands whole', async () => {
    const cs = CASES[0]
    const rows = cs.rows()
    const twins = rows.flatMap((b) => [b, { ...b, t: b.t + 30 }])
    const full = await read({ ...cs, rows, drawn: false })
    const cut = await read({ ...cs, rows: twins })
    expect(keepRthBars(cut.rows).length, 'NON-VACUITY: the store folds the twins').toBeLessThan(twins.length / 2 + 10)
    expect(keepRthBars(cut.rows).length).toBeGreaterThanOrEqual(Math.min(cut.drawn, keepRthBars(full.rows).length))
    expect(cut.rows.at(-1).t).toBe(full.rows.at(-1).t)
  })
})

describe('T8 — a view that needs more than a trimmed landing kept (review of #6571 R2)', () => {
  const cs = CASES[0]
  const keyAt = (iso) => keyOf({ sym: 'ABC', tf: '1', session: 'rth', window: viewWindowOfDate(iso, '1') })
  const need = rowsLeftOfDate(WIDE)
  const ask = { priority: 'urgent', depth: windowReadRows(need), session: 'rth', drawn: windowDrawnRows(need) }
  /** a network over `rows` with `K` landed trimmed (and `others` dated windows after it) */
  async function trimmed({ evict = false, timers = false } = {}) {
    const rows = cs.rows()
    const source = lake('ABC', 1, rows)
    const n = net(source, rows, { timers })
    const K = keyAt(cs.iso)
    await n.network.fetchOnce(K, ask)
    await flush()
    if (evict) {
      for (let i = 1; i <= WHOLE_KEPT_MAX; i++) await n.network.fetchOnce(keyAt(isoAdd(cs.iso, -7 * i)), ask)
      await flush()
    }
    return { ...n, rows, source, K }
  }
  it('R2-1(b) widenWindow lands the kept whole answer in the same task: the whole read, no read asked', async () => {
    const full = await read({ ...cs, rows: cs.rows(), drawn: false })
    const { registry, network, source, request, K } = await trimmed()
    expect(registry.peek(K).bars.length, 'NON-VACUITY: trimmed').toBeLessThan(full.rows.length * 0.5)
    expect(network.windowShort(K, NO_TRIM)).toBe(true)
    expect(network.windowShort(K, ask.drawn), 'CONTROL: the view it was trimmed for').toBe(false)
    const loads = source.loads
    expect(network.widenWindow(K, NO_TRIM)).toBe(true)
    expect(ohlcv(registry.peek(K).bars), 'landed before the call returned').toEqual(ohlcv(full.rows))
    expect(source.loads, 'no read').toBe(loads)
    expect(request).not.toHaveBeenCalled()
    expect(network.windowShort(K, NO_TRIM)).toBe(false)
    expect(network.windowStands(K, NO_TRIM), 'the whole answer stands for its read').toBe(ask.depth)
  })
  it('R2-1(b) CONTROL never over rows that moved on: other rows landed since, the kept answer is not landed', async () => {
    const { registry, network, K } = await trimmed()
    const was = registry.peek(K).bars
    const now = was.map((b) => ({ ...b, c: b.c + 0.01, h: b.h + 0.01 }))
    registry.dispatch(K, { type: 'rest-full', key: K, gen: registry.getSnapshot(K).gen, payload: { ticker: 'ABC', tf: '1', bars: now } })
    const held = registry.peek(K).bars
    expect(held, 'NON-VACUITY: other rows landed').not.toBe(was)
    expect(network.widenWindow(K, NO_TRIM)).toBe(false)
    expect(registry.peek(K).bars).toBe(held)
  })
  it('R2-1(b) a wider second subscriber lands it in its start, before any timer runs', async () => {
    const full = await read({ ...cs, rows: cs.rows(), drawn: false })
    const { registry, network, K } = await trimmed()
    const stop1 = network.start(K, { session: 'rth', depth: ask.depth, drawn: ask.drawn })
    const stop2 = network.start(K, { session: 'rth', depth: ask.depth, drawn: NO_TRIM })
    expect(ohlcv(registry.peek(K).bars)).toEqual(ohlcv(full.rows))
    stop2(); stop1()
  })
  it('R2-1(a) the whole answer no longer kept: widenWindow says so, and the rows stay short (the hold stands)', async () => {
    const { network, K } = await trimmed({ evict: true })
    expect(network.windowShort(K, NO_TRIM)).toBe(true)
    expect(network.widenWindow(K, NO_TRIM)).toBe(false)
    expect(network.windowShort(K, NO_TRIM), 'still short: the hold stands').toBe(true)
  })
  it('R2-2 a wider view: while its rows are short, nothingOlder never says nothing more is coming', async () => {
    const { registry, network, K } = await trimmed({ evict: true, timers: true })
    const wide = windowDrawnRows(rowsLeftOfDate(WIDE * 2))
    const bad = []
    const check = (why) => { if (keepRthBars(registry.peek(K).bars).length < wide && network.nothingOlder(K)) bad.push(why) }
    const off = registry.subscribe(K, () => check('change'))
    expect(network.nothingOlder(K), 'NON-VACUITY: the trimmed key alone reads as answered').toBe(true)
    const stop1 = network.start(K, { session: 'rth', depth: ask.depth, drawn: ask.drawn })
    const stop2 = network.start(K, { session: 'rth', depth: windowReadRows(rowsLeftOfDate(WIDE * 2)), drawn: wide })
    check('after its start (the read queued)')
    await flush()
    check('settled')
    expect(bad).toEqual([])
    expect(keepRthBars(registry.peek(K).bars).length).toBeGreaterThanOrEqual(wide)
    off(); stop2(); stop1()
  })
  it('R2-1(a) store.ensure of a view the evicted landing is short of reads it again, and lands its rows', async () => {
    let fakeDb = installFakeIndexedDB()
    memClear(); fakeDb._clear(); localStorage.clear()
    const source = lake('ABC', 1, cs.rows())
    const store = createBarStore({
      request: vi.fn(() => new Promise(() => {})), stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: createHistoryFeed({ source }),
    })
    const until = [STATUS.UPDATING, STATUS.CONTEXT, STATUS.CURRENT, STATUS.UNAVAILABLE]
    const K = keyAt(cs.iso)
    await store.ensure(K, { ...ask, priority: 'background', until })
    for (let i = 1; i <= WHOLE_KEPT_MAX; i++) await store.ensure(keyAt(isoAdd(cs.iso, -7 * i)), { ...ask, priority: 'background', until })
    // (CONTROL, the rail can fail: the newest window, whose whole answer IS kept, lands it inside the ensure call, before
    // its first await: store.ensure widens first)
    const newest = keyAt(isoAdd(cs.iso, -7 * WHOLE_KEPT_MAX))
    expect(store.windowShort(newest, NO_TRIM)).toBe(true)
    const pending = store.ensure(newest, { ...ask, priority: 'background', drawn: NO_TRIM, until })
    expect(store.windowShort(newest, NO_TRIM), 'landed whole in the call').toBe(false)
    await pending
    expect(store.windowShort(K, NO_TRIM)).toBe(true)
    const s = await store.ensure(K, { ...ask, priority: 'background', drawn: NO_TRIM, until })
    expect(keepRthBars(s.bars).length).toBeGreaterThan(ask.drawn * 1.5)
    expect(store.windowShort(K, NO_TRIM)).toBe(false)
    store.dispose?.()
  })
})

describe('T9 — one table, both rules (#6578 LOOKBACK_CASES): the trim and the switch\'s floor read the same answer', () => {
  const base = windowDrawnRows(rowsLeftOfDate(WIDE))
  for (const [name, edit, args, expected] of LOOKBACK_CASES) {
    it(name, () => {
      const raw = historyLookbackOf({ cs: edit(lookbackBase()), ...args })
      expect(raw).toBe(expected)
      // the trim: whole (NO_TRIM) when unknown; else the view's drawn rows, raised by any reach past the 400 they carry
      const drawn = drawnWithLookback(base, trimLookback(raw))
      expect(drawn).toBe(expected == null ? NO_TRIM : base + Math.max(0, expected - DRAWN_LOOKBACK_ROWS))
      // the floor (#6576 paintLog viewNeedOfSpan's rule, the same answer): a narrow view may drop to width + 400 only when
      // the reach is known and within those 400 rows; the trim keeps no fewer drawn rows than that view would ask
      const floorRelaxes = raw != null && raw <= VIEW_LOOKBACK_ROWS
      expect(drawn === base, `${name}: the trim keeps the plain view exactly when the floor relaxes`).toBe(floorRelaxes)
    })
  }
  it('three of them end to end: the default chart trims, an EMA 58 trims deeper, a year AVWAP lands whole', async () => {
    const cs = CASES[0]
    const rows = cs.rows()
    const full = await read({ ...cs, rows, drawn: false })
    const at = (n) => LOOKBACK_CASES.find(([name]) => name.startsWith(n))
    const run = async ([, edit, args]) => read({ ...cs, rows, lookback: trimLookback(historyLookbackOf({ cs: edit(lookbackBase()), ...args })) })
    const def = await run(at('the default chart (9'))
    const ema58 = await run(at('EMA 58'))
    const year = await run(at('AVWAP anchored at the year'))
    expect(def.rows.length).toBeLessThan(full.rows.length * 0.5)
    expect(ema58.rows.length).toBeGreaterThan(def.rows.length)
    expect(keepRthBars(ema58.rows).length).toBe(def.drawn + 6)
    expect(ohlcv(year.rows)).toEqual(ohlcv(full.rows))
  })
})
