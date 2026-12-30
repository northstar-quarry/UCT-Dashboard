// VIX'S 1h CHART ACROSS THE DAY ITS HOURS BECAME RIGHT (2026-12-30, api/index_bars.py `_vix_hours`). Its days older than Yahoo's 30-minute rows start at
// 10:00, on the clock's hours, as they always did; every later day starts at 09:30. One answer holds both, a day only ever one kind.
//   S1 the days stand side by side at 1, 2, 3 and 4 hours: each candle is made of its own day alone, and a right day's are the ones its 30-minute rows make
//   S2 scrolled back while the chart is open, the seam in its first answer or in the window it scrolls into: the server's own rows, each once, and nothing
//      drawn before moves
//   S3 a chart open while the server changes: its next answer, under another `cache_key` (bar_contract `_SERIES_VERSION`), leaves none of the old hours
//      on any day, there or after a scroll back
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf } from './testing/quietMarket'
import { etMinuteOfDay, keepRthBars } from '../../components/chart/barTime'
import { customSpecOf, deriveCustomTf } from '../../components/chart/customTfRows'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended } from '../../utils/viewSession'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOT = new Set(['2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-11-27'])   // (no session, and a short one)
const DAYS = []
for (let d = Date.UTC(2026, 2, 16); d <= Date.UTC(2026, 11, 22); d += 86400e3) {
  const iso = new Date(d).toISOString().slice(0, 10)
  if (![0, 6].includes(new Date(d).getUTCDay()) && !NOT.has(iso)) DAYS.push(iso)
}
const RIGHT = DAYS.slice(-59), NOW = et('2026-12-22', 19, 30)
// (New York is an hour nearer in summer time: `et` counts UTC-5, so the days before November are moved by hand)
const summer = (iso) => (iso < '2026-11-01' ? 3600 : 0)
const trades = (iso) => steady(et(iso, 3, 15) - summer(iso), et(iso, 16, 14) - summer(iso), 3).map(([t, p], i) => [t, p + ((i * 7) % 23) / 10])
const rows = (slot, days) => days.flatMap((d) => rowsOf(trades(d), slot, { rth: false }))
/** The server's rows once the newest `n` days are right. */
const withRight = (n) => [...rows('60e', DAYS.slice(0, -n)), ...rows('60', DAYS.slice(-n))]
const OLD60 = rows('60e', DAYS), NEW60 = withRight(59)
const dayOf = (t) => new Date((t - 18000) * 1000).toISOString().slice(0, 10)
/** Per day, the kinds of hours a regular chart draws of it: 'open' (…:30), 'clock' (…:00). */
function kinds(bars) {
  const out = new Map()
  for (const b of keepRthBars(bars)) { const k = b.t % 3600 ? 'open' : 'clock'; const d = dayOf(b.t); out.set(d, (out.get(d) ?? new Set()).add(k)) }
  return out
}
const both = (bars) => [...kinds(bars)].filter(([, k]) => k.size > 1).map(([d]) => d)
const px = (list) => list.map(({ t, o, h, l, c }) => ({ t, o, h, l, c }))
/** What the store keeps of an answer: no row from before 04:00. */
const kept = (list) => list.filter((b) => etMinuteOfDay(b.t) >= 240)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000); setViewShowExtended(false) })
afterEach(() => { vi.useRealTimers(); setViewShowExtended(false) })

describe('S1 side by side', () => {
  it('the fixture: 59 right days after the old ones, one kind a day', () => {
    expect([kinds(NEW60).size, both(NEW60)]).toEqual([DAYS.length, []])
    expect([...kinds(NEW60).values()].map((k) => [...k][0]).join()).toBe([...DAYS.slice(0, -59).map(() => 'clock'), ...RIGHT.map(() => 'open')].join())
  })
  it.each(['120', '180', '240'])('%s minutes', (tf) => {
    const spec = customSpecOf(tf, false)
    expect(spec.base).toBe('60')
    const all = deriveCustomTf(NEW60, spec), seam = et(RIGHT[0], 0) - summer(RIGHT[0])
    expect(all.every((b, i) => i === 0 || b.t > all[i - 1].t), 'in order, none twice').toBe(true)
    expect(px(all.filter((b) => b.t >= seam)), 'the right days, as their 30-minute rows make them').toEqual(px(deriveCustomTf(rows('30', RIGHT), { ...spec, base: '30' })))
    expect(px(all.filter((b) => b.t < seam)), 'the older ones, as they were').toEqual(px(deriveCustomTf(OLD60, spec).filter((b) => b.t < seam)))
    const perDay = new Map()
    for (const b of all) if (b.t >= seam) perDay.set(dayOf(b.t), (perDay.get(dayOf(b.t)) ?? 0) + 1)
    expect([perDay.size, ...new Set(perDay.values())], 'every right day its whole number of candles').toEqual([59, Math.ceil(390 / Number(tf))])
  })
})

/** A page on VIX's regular 1h chart; `server.rows` is what the server holds. */
function page() {
  const key = keyOf({ sym: 'VIX', tf: '60', session: 'rth' }), server = { rows: NEW60, version: 'b2', asked: [] }
  const request = async (url) => {
    const q = new URL(String(url), 'http://x').searchParams, bars = Number(q.get('bars')), since = Number(q.get('since') || 0)
    if (!String(url).startsWith('/api/bars/VIX')) throw new Error('not in this rail')
    server.asked.push([bars, since || null])
    const list = server.rows.filter((b) => b.t > since).slice(-bars)
    return { ticker: 'VIX', tf: '60', bars: list, contract: 1, grid: 'rth-tv', session: 'rth', cache_key: `${server.version}:VIX:60:rth-tv`, series_rev: null, history_rev: null, verified_through: null,
      complete_through: null, developing: null, refreshed_at: NOW, refresh_state: 'fresh' }
  }
  const store = createBarStore({
    request, stream: fakeStream(), pushEnabled: () => false, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false, random: () => 0 })
  const ask = async (o = {}) => { pf.ensure(key, { until: [], priority: 'urgent', local: false, session: 'rth', ...o }); await vi.advanceTimersByTimeAsync(3_000) }
  /** the chart scrolled to its left edge (useBarSnapshotBars `_loadOlder`); an index's server answers with its newest rows whatever `to=` says */
  const back = async () => { store.scrollBack(key, { priority: 'urgent', session: 'rth' }); await vi.advanceTimersByTimeAsync(3_000) }
  return { key, server, ask, back, held: () => store.peek(key)?.bars ?? [], end: () => store.dispose() }
}

describe('S2 scrolled back while the chart is open', () => {
  it.each([[59, true], [100, false]])('%s right days (the seam in the first answer: %s)', async (n, inFirst) => {
    const w = page(), all = kept(withRight(n))
    w.server.rows = withRight(n)
    await w.ask()
    const first = px(w.held())
    expect([...kinds(w.held()).values()].some((k) => k.has('clock')), `NON-VACUITY: ${JSON.stringify(w.server.asked)}`).toBe(inFirst)
    await w.back()
    const got = w.held()
    expect(got.length, `deeper: ${JSON.stringify(w.server.asked)}`).toBeGreaterThan(first.length)
    expect([...kinds(got).values()].some((k) => k.has('clock')), 'over the seam').toBe(true)
    expect(px(got), 'the server\'s newest rows, each once').toEqual(px(all).slice(-got.length))
    expect([both(got), px(got).slice(-first.length)], 'what was drawn stays').toEqual([[], first])
    w.end()
  })
})

describe('S3 a chart open while the server changes', () => {
  it('its next answer, and a deeper read', async () => {
    const w = page()
    w.server.rows = OLD60; w.server.version = 'b1'
    await w.ask({ depth: 5000 })
    expect([w.held().length, both(w.held()), [...kinds(w.held()).values()].every((k) => k.has('clock'))], 'NON-VACUITY: whole, on the clock\'s hours').toEqual([kept(OLD60).length, [], true])
    w.server.rows = NEW60; w.server.version = 'b2'
    await w.ask()
    const got = w.held()
    expect(both(got), `no day of both kinds: ${JSON.stringify(w.server.asked)}`).toEqual([])
    expect([...kinds(got).values()].filter((k) => k.has('open')).length, 'every right day').toBe(59)
    expect(px(got), 'the server\'s newest rows, none missing').toEqual(px(kept(NEW60)).slice(-got.length))
    await w.back()
    expect([both(w.held()), px(w.held())]).toEqual([[], px(kept(NEW60)).slice(-w.held().length)])
    expect(w.held().length, 'not shorter').toBeGreaterThanOrEqual(got.length)
    w.end()
  })
})

