// ⛔⛔ (2026-12-10, the 250-switch random-ticker sweep) A THIN NAME'S INTRADAY CHART IS NOT HELD 4 s FOR ROWS NOBODY IS FETCHING.
// GEMQ 1m (1 row), MUNJ 1m (4 rows), XVNV 60m (251 rows): the full answer landed, short of the view and with no proof of the
// whole series (`series_from`: the server states it only after a deep fetch a first page never runs). The prepare reported
// 'current', the switch refused a short unproved copy, nothing more was asked, and the hang guard (4 s) painted the same
// rows. The report is now settled by one more full ask, SHORT_SETTLE_MS on (prefetch settleShort).
//   S1 (red first) the second full answer brings nothing older: 'settled', in about a second, never before that answer
//   S2 CONTROL the server states the series' first row: 'current' at once, no second ask
//   S3 the second answer brings OLDER rows (the server's own fetch landed): asked again, settled on what it brought
//   S4 CONTROL the lake's depth still due: never settled, and nothing asked meanwhile
//   S5 CONTROL an answer that covers the view: 'current' at once, one ask
//   S6 CONTROL the second ask fails: never settled (the switch holds, as before)
//   S7 CONTROL a caller that names no need: as before
// Real store, network, persist and facade; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, SHORT_SETTLE_MS } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { HANDOFF_HANG_MS } from '../../hooks/handoffBudget'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm) / 1000 }
const NOW = et('2026-12-08', 11, 2) * 1000                     // Tue 11:02 ET, the session running
const LAST = et('2026-12-08', 10, 55)                           // the newest closed 5m bucket
const bar = (t) => ({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 1000 })
function rthRows(n, last = LAST) {
  const out = []
  for (let t = last; out.length < n; t -= 300) {
    const d = new Date((t - 5 * 3600) * 1000)
    const m = d.getUTCHours() * 60 + d.getUTCMinutes()
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || m < 570 || m > 955) continue
    out.push(bar(t))
  }
  return out.reverse()
}
const answer = (rows, extra = {}) => ({
  ticker: 'THIN', tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:THIN:5:eth-clock',
  series_rev: 7000, history_rev: 7, verified_through: LAST + 300, complete_through: LAST + 300, tail_status: 'current',
  developing: null, ...extra,
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** `full(i)`: the i-th FULL answer (a since= delta and an older window are not counted). */
function page({ full, lake = async () => { throw new Error('lake down') } }) {
  let fulls = 0
  const request = vi.fn(async (url) => {
    const u = String(url)
    if (/[?&]to=/.test(u)) return answer([])
    if (/[?&]since=/.test(u)) return answer([bar(LAST)])
    return full(fulls++)
  })
  const store = createBarStore({
    request, history: { olderBars: vi.fn(lake) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { store, pf, asked: () => fulls, rows: () => pf.heldRows('THIN', '5', { showExtended: false, upTo: COVER_ROWS }) }
}
const press = (w, need = COVER_ROWS) => {
  let v = 'PENDING'
  // (the switch's own order: the prepare's report, then the settle; useSymbolHandoff)
  w.pf.prepareForDisplay('THIN', '5', { showExtended: false, need })
    .then((out) => { w.reported = out; return w.pf.settleShort('THIN', '5', { showExtended: false, need }) })
    .then((x) => { v = x ?? w.reported }, () => { v = 'REJECTED' })
  return () => v
}

describe('a thin name\'s intraday switch settles on a second full answer', () => {
  it('S1 the same rows twice: settled, long before the hang guard, and never before the second answer', async () => {
    const w = page({ full: () => answer(rthRows(4)) })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(SHORT_SETTLE_MS - 50)
    expect(w.asked(), 'non-vacuity: the first answer landed').toBe(1)
    expect(w.reported, 'the prepare reports no later than it did').toBe('current')
    expect(out(), 'settled on one answer').toBe('PENDING')
    await vi.advanceTimersByTimeAsync(1200)
    expect(out()).toBe('settled')
    expect(w.asked()).toBe(2)
    expect(w.rows()).toBe(4)
    expect(SHORT_SETTLE_MS * 3).toBeLessThan(HANDOFF_HANG_MS)
  })
  it('S2 CONTROL: the server states the first row: current, no second ask', async () => {
    const rows = rthRows(4)
    const w = page({ full: () => answer(rows, { series_from: rows[0].t }) })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(4000)
    expect(out()).toBe('current')
    expect(w.asked()).toBe(1)
  })
  it('S3 older rows in the second answer: asked once more, then settled on them', async () => {
    const w = page({ full: (i) => answer(rthRows(i === 0 ? 4 : 30)) })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(SHORT_SETTLE_MS + 200)
    expect(w.asked(), 'non-vacuity: the second answer landed').toBeGreaterThanOrEqual(2)
    expect(out(), 'settled although the second answer brought more').not.toBe('settled')
    await vi.advanceTimersByTimeAsync(2500)
    expect(out()).toBe('settled')
    expect(w.rows()).toBe(30)
  })
  it('S4 CONTROL: the lake\'s depth still due: never settled, nothing more asked', async () => {
    const w = page({ full: () => answer(rthRows(4)), lake: () => new Promise(() => {}) })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.pf.lakePending('THIN', '5', { showExtended: false }), 'non-vacuity: the lake is due').toBe(true)
    expect(out()).not.toBe('settled')
    expect(w.asked()).toBe(1)
  })
  it('S5 CONTROL: an answer that covers the view: current at once, one ask', async () => {
    const w = page({ full: () => answer(rthRows(1152)) })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(4000)
    expect(out()).toBe('current')
    expect(w.asked()).toBe(1)
  })
  it('S6 CONTROL: the second ask fails: never settled', async () => {
    const w = page({ full: (i) => { if (i === 0) return answer(rthRows(4)); throw Object.assign(new Error('500'), { status: 500 }) } })
    const out = press(w)
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.asked(), 'non-vacuity: asked again').toBeGreaterThanOrEqual(2)
    expect(out()).not.toBe('settled')
  })
  it('S7 CONTROL: no need named: as before', async () => {
    const w = page({ full: () => answer(rthRows(4)) })
    const out = press(w, 0)
    await vi.advanceTimersByTimeAsync(4000)
    expect(out()).not.toBe('settled')
    expect(w.asked()).toBe(1)
  })
})
