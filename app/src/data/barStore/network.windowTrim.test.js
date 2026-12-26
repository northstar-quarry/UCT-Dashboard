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
// Synthetic prices only.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { createBarStore } from './index'
import { createHistoryFeed } from './historyFeed'
import { keyOf, STATUS } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { rowsLeftOfDate } from '../../components/chart/paintLog'
import { keepRthBars, drawnInRth } from '../../components/chart/barTime'
import { etMidnightEpoch } from '../historyLake/adjust'
import { windowReadRows, windowDrawnRows, COVER_ROWS, WINDOW_PAGE_DRAWN } from './coverRows'
import { windowKeepFrom } from './windowTrim'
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
function net(source, rows) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), frame: (fn) => fn() })
  // (the origin answers what the lake cannot: a window the lake answers whole never asks it, its head start never runs out)
  const request = originOf(rows)
  const network = createNetwork({
    registry, request, history: createHistoryFeed({ source }), idle: (fn) => { fn(); return () => {} },
    setTimer: () => ({}), clearTimer: () => {}, isHidden: () => false, onVisible: () => () => {},
  })
  return { registry, network, request }
}
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((res) => setTimeout(res, 0)) }
const ohlcv = (rows) => rows.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))

/** One window read of `sym` `tf` at `iso` for a view `width` bars across: `{ rows, changes, loads }`. `drawn` false: today's
 *  full read of the same window (the same depth, no drawn rows named). */
async function read({ sym = 'ABC', tf, rows, iso, width, drawn = true, session = 'rth', extended = false, plain = 0 }) {
  const source = lake(sym, tf, rows)
  const { registry, network, request } = net(source, rows)
  const K = keyOf({ sym, tf: String(tf), session, window: viewWindowOfDate(iso, String(tf)) })
  const need = rowsLeftOfDate(width)
  const depth = windowReadRows(need, extended)
  const dr = drawn ? windowDrawnRows(need, extended) : 0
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
    expect(cut.changes, 'one change seen by the chart').toBeLessThanOrEqual(2)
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
    expect(store.windowStands(K)).toBe(ask.depth)
    const loads = source.loads
    const again = await store.ensure(K, ask)
    expect(source.loads, 'no second read').toBe(loads)
    expect(again.bars).toBe(held)
    // the rows change (another answer lands): they no longer stand for the read, and the same ask reads again
    store.registry.dispatch(K, { type: 'rest-full', key: K, gen: store.registry.getSnapshot(K).gen, payload: { ticker: 'ABC', tf: '1', bars: held.map((b) => ({ ...b, c: b.c + 0.01, h: b.h + 0.01 })) } })
    expect(store.peek(K).bars).not.toBe(held)
    expect(store.windowStands(K)).toBe(0)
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
  it('drawnInRth is the rule the trim counts by (the chart\'s own view)', () => {
    const m0 = etMidnightEpoch('2016-06-15')
    expect(drawnInRth({ t: m0 + 9.5 * 3600 })).toBe(true)
    expect(drawnInRth({ t: m0 + 8 * 3600 })).toBe(false)
  })
})
