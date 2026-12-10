// ⛔⛔ (2026-12-10, the 250-switch random-ticker sweep) A THIN NAME'S INTRADAY CHART IS NOT HELD 4 s FOR ROWS NOBODY HAS.
// GEMQ 1m (1 row), MUNJ 1m (4 rows), XVNV 60m (251 rows): the full answer landed, short of the view and with no proof of the
// whole series (`series_from`: stated only after a deep fetch a first page never runs). The switch held to its hang guard.
// The server's full answer now states the first row it holds (`held_from`, api/routers/bars `_stamp_held_from`), and the
// switch shows short rows once they reach back to it AND the history lake has loaded and has nothing older either.
//   N1 (red first) both say so: nothing older, on ONE request
//   N2 CONTROL a deep name whose lake FAILED (AAPL 5m: a 1,152-row page cut by its cap): never
//   N3 CONTROL the lake failed, the server's first row held: never (a failed load says nothing)
//   N4 CONTROL the lake still loading: not yet; true once it answers
//   N5 CONTROL a server that states nothing (an older one): never
//   N6 CONTROL the lake brings older rows: they are held, and the statement still holds only for what is held
//   N7 CONTROL no lake on this page: never
//   N8 the server holds only today's rows while it backfills, the lake ends yesterday (no bar in common: the reducer refuses
//      its rows): never, whichever of the two lands first
//   N9 CONTROL the lake's rows share the held bars: joined, and the view is covered
// Real store, network, persist and facade; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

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
const NONE = async () => ({ bars: [], exhausted: true })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const SESS = { showExtended: false }
async function page({ rows = rthRows(4), from = rows[0].t, lake = NONE, wait = 1500 } = {}) {
  let fulls = 0
  const request = vi.fn(async (url) => {
    if (/[?&](to|since)=/.test(String(url))) return answer([])
    fulls++
    return answer(rows, from == null ? {} : { held_from: from })
  })
  const store = createBarStore({
    request, history: lake ? { olderBars: vi.fn(lake) } : null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  let out = 'PENDING'
  pf.prepareForDisplay('THIN', '5', { ...SESS, need: COVER_ROWS }).then((x) => { out = x })
  await vi.advanceTimersByTimeAsync(wait)
  return { pf, out: () => out, asked: () => fulls, held: () => store.peek(pf.keyFor('THIN', '5', SESS))?.bars.length ?? 0, older: () => pf.nothingOlder('THIN', '5', SESS) }
}

describe('nothing older is coming for a thin name', () => {
  it('N1 the server\'s first row is held and the lake has none: true, on one request', async () => {
    const w = await page()
    expect(w.out(), 'non-vacuity: the prepare reported, short of the view').toBe('current')
    expect(w.held()).toBe(4)
    expect(w.pf.holdsWholeSeries('THIN', '5', SESS), 'the proof rule is another question, and says no').toBe(false)
    expect(w.older()).toBe(true)
    expect(w.asked()).toBe(1)
  })
  it('N2 CONTROL: a deep name, its page cut by the cap, its lake failed: never', async () => {
    const rows = rthRows(468)
    const w = await page({ rows, from: rows[0].t - 900 * 86400, lake: async () => { throw new Error('lake down') } })
    expect(w.held(), 'non-vacuity: short of the view').toBeLessThan(COVER_ROWS)
    expect(w.older(), 'a deep name painted short').toBe(false)
  })
  it('N3 CONTROL: the lake failed: never, though the server\'s first row is held', async () => {
    const w = await page({ lake: async () => { throw new Error('lake down') } })
    expect(w.pf.lakeUnavailable('THIN', '5', SESS), 'non-vacuity: the lake failed').toBe(true)
    expect(w.older()).toBe(false)
  })
  it('N4 CONTROL: the lake still loading: not yet', async () => {
    // (two loads: the first frame's pieces, then the whole depth; both wait on the one gate)
    let open = null
    const gate = new Promise((resolve) => { open = resolve })
    const w = await page({ lake: async () => { await gate; return { bars: [], exhausted: true } } })
    expect(w.held()).toBe(4)
    expect(w.older()).toBe(false)
    open()
    await vi.advanceTimersByTimeAsync(50)
    expect(w.older()).toBe(true)
  })
  it('N5 CONTROL: a server that states nothing: never', async () => {
    const w = await page({ from: null })
    expect(w.held()).toBe(4)
    expect(w.older()).toBe(false)
  })
  it('N6 CONTROL: a page cut short of the server\'s first row, the lake with none: never', async () => {
    const rows = rthRows(4)
    const w = await page({ rows, from: rows[0].t - 300 })
    expect(w.older()).toBe(false)
  })
  // ⛔ (review of #4491) the lake LOADED, and did not fail: its older rows were refused, not absent
  const YESTERDAY = et('2026-12-07', 15, 55)
  it.each([['after the answer', 300], ['before the answer', 0]])('N8 only the rows of today held, a lake ending yesterday, landing %s: never', async (_w, ms) => {
    const rows = rthRows(4)
    const older = rthRows(900, YESTERDAY)
    const lake = vi.fn(async () => { if (ms) await new Promise((resolve) => setTimeout(resolve, ms)); return { bars: older, exhausted: false, complete: true } })
    const w = await page({ rows, from: rows[0].t, lake, wait: 3000 })
    expect(lake, 'non-vacuity: the lake answered').toHaveBeenCalled()
    expect(w.held(), 'non-vacuity: its rows were refused').toBe(4)
    expect(w.pf.lakeUnavailable('THIN', '5', SESS), 'non-vacuity: it did not fail').toBe(false)
    if (ms) expect(w.pf.lakePending('THIN', '5', SESS), 'non-vacuity: and it is not due').toBe(false)
    expect(w.older(), 'a short chart, then a fill-in').toBe(false)
  })
  it('N9 CONTROL: a lake that shares the held bars joins and covers the view', async () => {
    const rows = rthRows(4)
    const w = await page({ rows, from: rows[0].t, lake: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return { bars: rthRows(900), exhausted: false, complete: true } }, wait: 3000 })
    expect(w.held()).toBeGreaterThan(COVER_ROWS)
  })
  it('N7 CONTROL: no lake on this page: never', async () => {
    const w = await page({ lake: null })
    expect(w.held()).toBe(4)
    expect(w.older()).toBe(false)
  })
})
