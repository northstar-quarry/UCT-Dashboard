// ⭐⭐ (2026-12-19, the 12-18 market-hours sweep: all 11 click / typed hangs held 'behind:proof-short' / 'behind:no-proof' to the
// 4 s guard, the device holding the name's bars) A QUIET NAME'S TAIL IS PROVED BY THE DEVICE MINUTE FEED (prefetch
// _deviceTailProof), in a running regular session, where the server's proof falls short. Each condition, refused alone:
//   P1 a covering feed: the device copy fresh through the roll and equal to the rows held: proved (null); P1b CONTROL the
//      server's short proof alone, no device copy: 'proof-short'; P1c no server proof at all: proved the same way
//   P2 the feed has a regular-session hole (the overlay hands out the seed alone, stamped through its as-of day): refused
//   P3 the feed lags: the copy 121 s old (a 5m view, past the roll, so the roll alone would not refuse it): refused; 100 s old: proved
//   P4 the device's rows differ from the rows held: a volume, a close, a bar the answer lacks (the stream ahead of REST), a bar
//      the device lacks: refused
//   P5 a symbol the device does not hold (no copy): refused
//   P6 the name is TRADING: printing in every bar ('active') or just printed ('printing'): the rules after the proof still refuse
//   P7 the copy is a minute short of the roll (the frame not landed): 'proof-short'; the look's re-read (recheckBehind) asks the
//      device for a newer copy, and once it holds one: proved
//   P8 an extended-hours view, a kill seen: refused (the device's copy is the regular session's rows)
// Real store, network, persist and facade; a fake device source; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { isRthBar } from '../../components/chart/barTime'
import { __resetChartSpeedForTests, noteDeviceStoreStopped } from '../../lib/chartSpeed'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm, ss = 0) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000 }
const ROLL = et('2026-12-08', 11, 48)                           // Tue 11:48 ET: the 1m roll; the newest closed bar is 11:47
const NOW = ROLL + 12                                           // 12 s after it: the device's frame of 11:47 has landed
const LAST = et('2026-12-08', 10, 15)                           // the quiet name's last print today
/** `n` regular-session rows of `stepS`, the newest at `last`, walking back over the nights. */
function rthRows(n, stepS, last) {
  const out = []
  for (let t = last; out.length < n; t -= stepS) if (isRthBar(t)) out.push({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 100 })
  return out.reverse()
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); __resetChartSpeedForTests(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers(); __resetChartSpeedForTests() })

const RTH = { showExtended: false }
/** A device source whose client holds `copy` (null: nothing) for every peek; `reads` records the re-reads. */
function device(copy) {
  const d = { copy, reads: [] }
  d.source = () => ({
    peek: () => d.copy,
    read: (sym, tf, opts) => { d.reads.push({ sym, tf, ...opts }); return Promise.resolve(d.copy) },
  })
  return d
}
function page({ tf = '1', vt = ROLL - 75, last = LAST, dev = device(null), rows = null } = {}) {
  const step = Number(tf) * 60
  const bars = rows ?? rthRows(COVER_ROWS + 100, step, last)
  const request = vi.fn(async (url) => ({ ticker: 'QUIET', tf, bars: /[?&]since=/.test(String(url)) ? [] : bars, contract: 1, grid: 'eth-clock',
    session: 'rth', cache_key: `b1:QUIET:${tf}:eth-clock`, series_rev: 7000, history_rev: 7, verified_through: vt,
    complete_through: null, tail_status: 'unverified', retry_after: 4, developing: null }))
  const store = createBarStore({
    request, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, deviceSource: dev.source })
  return { pf, store, request, bars, dev }
}
async function answered(o = {}) {
  const w = page(o)
  await w.store.ensure(w.pf.keyFor('QUIET', o.tf || '1', RTH), { session: 'rth', until: [] })
  const held = w.store.peek(w.pf.keyFor('QUIET', o.tf || '1', RTH))
  return { ...w, held, why: (opts = RTH) => w.pf.newestBarWhy('QUIET', o.tf || '1', opts) }
}
/** The device's copy of the rows `bars` (closed rows, the server's grain), complete through `through`. */
const copyOf = (bars, through, extra = {}) => ({ n: bars.length, rows: bars.map((b) => ({ ...b })), through, formingT: null, ...extra })

describe("a quiet name's tail proved by the device minute feed", () => {
  it('P1 a covering feed, equal rows: proved; P1b CONTROL without it the server proof is short', async () => {
    const w = await answered()
    expect(w.held.restSeen, 'non-vacuity: answered').toBe(true)
    expect(w.held.bars.length, 'non-vacuity: rows held').toBeGreaterThan(100)
    expect(w.why(), 'P1b CONTROL: no device copy').toBe('proof-short')
    w.dev.copy = copyOf(w.held.bars, ROLL)
    expect(w.why()).toBe(null)
    expect(w.pf.onlyNewestUnproven('QUIET', '1', RTH)).toBe(true)
  })
  it('P1c no server proof at all: proved by the device the same way', async () => {
    const w = await answered({ vt: null })
    expect(w.why(), 'CONTROL').toBe('no-proof')
    w.dev.copy = copyOf(w.held.bars, ROLL)
    expect(w.why()).toBe(null)
  })
  it("P2 a regular-session hole in the feed: the device hands out the seed alone (yesterday's stamp): refused", async () => {
    // (a name with no print today, so the seed's rows ARE the rows held: only the stamp can refuse it)
    const w = await answered({ last: et('2026-12-07', 15, 59) })
    const seedEnd = Date.UTC(2026, 11, 8) / 1000                  // the seed's as-of day (Mon 12-07) end: engine.js seed.through
    w.dev.copy = copyOf(w.held.bars, ROLL)
    expect(w.why(), 'CONTROL: the overlay vouching').toBe(null)
    w.dev.copy = copyOf(w.held.bars, seedEnd)
    expect(w.why()).toBe('proof-short')
  })
  it('P3 the feed lags: 121 s behind on a 5m view (past the roll, so the roll alone would not refuse it) refused; 100 s proved', async () => {
    const nowS = et('2026-12-08', 11, 48)                     // 3 min after the 5m roll at 11:45 (the newest closed bar 11:40)
    vi.setSystemTime(nowS * 1000)
    const w = await answered({ tf: '5', vt: et('2026-12-08', 11, 30) })
    expect(w.why(), 'CONTROL: the server proof is short').toBe('proof-short')
    w.dev.copy = copyOf(w.held.bars, nowS - 121)
    expect(nowS - 121, 'non-vacuity: the stale copy still reaches past the roll').toBeGreaterThan(et('2026-12-08', 11, 45))
    expect(w.why(), 'lag 121 s').toBe('proof-short')
    w.dev.copy = copyOf(w.held.bars, nowS - 100)
    expect(w.why(), 'lag 100 s').toBe(null)
  })
  it("P4 the device's rows differ from the rows held: refused", async () => {
    const w = await answered()
    const bars = w.held.bars
    const last = bars.length - 1
    w.dev.copy = copyOf(bars, ROLL)
    expect(w.why(), 'CONTROL: equal').toBe(null)
    const edit = (i, o) => bars.map((b, j) => (j === i ? { ...b, ...o } : b))
    w.dev.copy = copyOf(edit(last, { v: 101 }), ROLL)
    expect(w.why(), 'a volume').toBe('proof-short')
    w.dev.copy = copyOf(edit(last, { c: 10.11 }), ROLL)
    expect(w.why(), 'a close').toBe('proof-short')
    w.dev.copy = copyOf(edit(last - 3, { h: 10.3 }), ROLL)
    expect(w.why(), 'an earlier bar of today').toBe('proof-short')
    w.dev.copy = copyOf([...bars, { t: et('2026-12-08', 11, 40), o: 10, h: 10, l: 10, c: 10, v: 5 }], ROLL)
    expect(w.why(), 'a bar the answer lacks').toBe('proof-short')
    w.dev.copy = copyOf(bars.filter((_, j) => j !== last - 2), ROLL)
    expect(w.why(), 'a bar the device lacks').toBe('proof-short')
    w.dev.copy = copyOf(bars.slice(0, last), ROLL)
    expect(w.why(), "the device's newest bar older than the answer's").toBe('proof-short')
  })
  it('P4b a forming row the device names is not compared (the bucket in progress)', async () => {
    const w = await answered()
    w.dev.copy = copyOf([...w.held.bars, { t: ROLL, o: 10, h: 10, l: 10, c: 10, v: 5 }], ROLL + 60, { formingT: ROLL })
    expect(w.why()).toBe(null)
  })
  it('P5 a symbol the device does not hold: refused', async () => {
    const w = await answered()
    w.dev.copy = null
    expect(w.why()).toBe('proof-short')
  })
  it("P6 the name is TRADING: 'active' and 'printing' still refuse with the device's proof", async () => {
    // prints in every bar up to the one just before the missing 11:47 bar
    const wa = await answered({ last: ROLL - 120 })
    wa.dev.copy = copyOf(wa.held.bars, ROLL)
    expect(wa.why()).toBe('active')
    // prints in some bars (one gap in the last ten), 1 s after the roll (inside TAIL_LAG_WINDOW_MS)
    vi.setSystemTime((ROLL + 1) * 1000)
    const rows = rthRows(COVER_ROWS + 100, 60, ROLL - 120).filter((b) => b.t !== ROLL - 120 - 5 * 60)
    const wp = await answered({ rows })
    wp.dev.copy = copyOf(wp.held.bars, ROLL)
    expect(wp.why()).toBe('printing')
  })
  it("P7 the copy a minute short of the roll: 'proof-short'; the look reads the device again, and its newer copy proves it", async () => {
    const w = await answered()
    w.dev.copy = copyOf(w.held.bars, ROLL - 60)
    expect(w.why()).toBe('proof-short')
    w.pf.recheckBehind('QUIET', '1', RTH)
    expect(w.dev.reads, 'the re-read: urgent, newer than the copy held').toEqual([{ sym: 'QUIET', tf: '1', urgent: true, newerThan: ROLL - 60 }])
    w.dev.copy = copyOf(w.held.bars, ROLL)
    expect(w.why()).toBe(null)
  })
  it('P8 an extended-hours view, a kill seen: refused', async () => {
    const w = await answered()
    w.dev.copy = copyOf(w.held.bars, ROLL)
    expect(w.why(), 'CONTROL').toBe(null)
    expect(w.why({ showExtended: true }), 'the extended view').toBe('proof-short')
    noteDeviceStoreStopped()
    expect(w.why(), 'killed').toBe('proof-short')
  })
})
