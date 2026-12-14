// ⭐⭐ (2026-12-14, the live pre-market sweep 13:10-13:30Z) A SWITCH NEVER WAITS ON A FULL READ ITS HELD COPY NO LONGER NEEDS.
// `since=` tails answered in 73 ms p50 (138 p95) while the slow switches' prepares sat on a FULL page (ALAB 60m 3,450 ms,
// CCL 1,911, ROP 1,963, BABA 1,314): the switch's own request left before the saved copy's read landed (HYDRATE_WAIT_MS), over
// an entry holding nothing, or joined a full read already in flight (the key's one slot). Real store, network and facade,
// a held fake server (a full page never answers unless a case releases it), synthetic prices.
//   N1 the saved copy lands after the switch's full read left: its `since=` tail goes out BESIDE the full read, and the
//      prepare commits on the copy it proves current and covering, the full read still out (settled by 'since', `held`)
//   N2 a full read already in flight (a warm of the key while it held nothing): the switch's own ask over the held copy is
//      a `since=` delta beside it, never a ride on it (settled by 'since')
//   N3 diagnostics: while the race waits, `asking` names the full read in flight and nothing has settled; a prepare whose
//      own full read answered says 'full'
//   C1 CONTROL (the 12-09 rule): a held copy SHORT of the view, topped up by its `since=` tail, is not committed: the
//      prepare waits for the full read, and reports on it
//   C2 CONTROL (the same history): a `since=` tail of another history_rev proves nothing: the prepare waits for the full
//      read of the new history, and that read is not voided by the tail (ONE full read: reducer besideDeltaFits)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, HYDRATE_WAIT_MS } from './prefetch'
import { encodeMeta, decodeEntry } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
// (the legacy local-paint rule says no: a saved copy 37 minutes old never paints by itself, so only an answer decides)
vi.mock('../../utils/marketSession', async (orig) => ({ ...(await orig()), isCacheCurrentForView: () => false }))

/** Unix s of ET wall time (EST: every date below is after 2026-11-01). */
const et = (hh, mm, ss = 0) => Date.UTC(2026, 11, 8, hh + 5, mm, ss) / 1000   // Tue 2026-12-08, the session running
const bar = (t) => ({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 1000 })
const rowsBetween = (from, to) => { const out = []; for (let t = from; t <= to; t += 300) out.push(bar(t)); return out }
const SAVED_LAST = et(10, 25)        // the saved copy: 09:30 .. 10:25 (12 rows), sealed through 10:30
const NOW_LAST = et(10, 55)          // at 11:02 the newest closed bucket is 10:55
function answer(sym, rows, { historyRev = 7, last = rows[rows.length - 1]?.t ?? NOW_LAST } = {}) {
  return {
    ticker: sym, tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:5:eth-clock`,
    series_rev: 7000, history_rev: historyRev, verified_through: last + 300, complete_through: last + 300, tail_status: 'current',
    developing: null,
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A page whose server answers `since=` tails at once (`since(sym, sinceT)`) and holds every full page until `releaseFull`. */
function page({ since = (sym, s) => answer(sym, rowsBetween(s + 1, NOW_LAST)), full = (sym) => answer(sym, rowsBetween(et(9, 30), NOW_LAST)) } = {}) {
  const fulls = []
  const request = vi.fn((url, { signal } = {}) => {
    const u = new URL(String(url), 'http://x')
    const sym = decodeURIComponent(u.pathname.split('/').pop())
    const s = u.searchParams.get('since')
    if (s != null) return Promise.resolve(since(sym, Number(s)))
    return new Promise((resolve, reject) => {
      fulls.push({ sym, answer: () => resolve(full(sym)) })
      signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) }, { once: true })
    })
  })
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const asks = () => request.mock.calls.map(([url]) => (/[?&]since=/.test(String(url)) ? 'since' : 'full'))
  const releaseFull = async () => { for (const f of fulls.splice(0)) f.answer(); await vi.advanceTimersByTimeAsync(50) }
  return { store, pf, request, asks, releaseFull, key: (sym) => pf.keyFor(sym, '5') }
}

/** The copy a visit at 10:31 saved (rows through `last`, sealed), as a reload reads it back (persist encodeMeta / decodeEntry). */
async function savedCopy(sym, { last = SAVED_LAST } = {}) {
  vi.setSystemTime(et(10, 31) * 1000)
  const w = page({ full: (s) => answer(s, rowsBetween(et(9, 30), last)) })
  const key = w.key(sym)
  const done = w.store.ensure(key, { priority: 'visible' })
  await vi.advanceTimersByTimeAsync(20)
  await w.releaseFull()
  await done
  const s = w.store.peek(key)
  expect(s.restSeen && s.sealedSpans.length > 0, 'NON-VACUITY: the visit left a sealed server copy').toBe(true)
  w.store.dispose?.()
  return { bars: s.bars, meta: { ...encodeMeta(s) } }
}

/** Page 2 at 11:02: the saved copy of `sym` lands through a cache read that takes `readMs` (the IDB busy). */
function reloadAt(w, sym, rec, readMs) {
  const key = w.key(sym)
  w.store.persist.hydrate = (k) => new Promise((r) => setTimeout(r, readMs)).then(() => {
    if (k === key) w.store.registry.dispatch(key, { type: 'idb-hit', key, payload: decodeEntry(key, rec) })
  })
}
const SESS = { showExtended: false }

describe('a switch never waits on a full read its held copy no longer needs', () => {
  it('N1 the saved copy lands after the full read left: its since= tail goes beside it, and the prepare commits on the copy', async () => {
    const rec = await savedCopy('ALB')
    vi.setSystemTime(et(11, 2, 10) * 1000)
    const w = page()
    reloadAt(w, 'ALB', rec, 300)
    let out = 'pending'
    w.pf.prepareForDisplay('ALB', '5', { ...SESS, need: 10 }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(HYDRATE_WAIT_MS + 20)
    expect(w.asks(), 'NON-VACUITY: the switch asked before the saved copy landed, over an entry holding nothing: a full page').toEqual(['full'])
    await vi.advanceTimersByTimeAsync(300)
    expect(w.asks(), 'the saved copy\'s since= tail never left beside the full read').toEqual(['full', 'since'])
    expect(out, 'the prepare waited on the full read with a current copy covering the view').toBe('current')
    const s = w.store.peek(w.key('ALB'))
    expect(s.bars.at(-1).t, 'the copy painted through the newest closed bucket').toBe(NOW_LAST)
    expect(w.pf.prepareSettledOf('ALB', '5', SESS), 'the record names the since= answer and the held copy').toMatchObject({ by: 'since', held: true })
    // ...and the full read's rows land after the paint, the same history: nothing in view moves
    const before = JSON.stringify(s.bars)
    await w.releaseFull()
    expect(JSON.stringify(w.store.peek(w.key('ALB')).bars)).toBe(before)
  })

  it('N2 a full read already in flight: the switch\'s own ask over the held copy is a since= delta beside it', async () => {
    const rec = await savedCopy('CCK')
    vi.setSystemTime(et(11, 2, 10) * 1000)
    const w = page()
    const key = w.key('CCK')
    w.store.ensure(key, { priority: 'background' })            // a warm of the key while it held nothing: a full page
    await vi.advanceTimersByTimeAsync(10)
    expect(w.asks(), 'NON-VACUITY: a full read is in flight').toEqual(['full'])
    w.store.registry.dispatch(key, { type: 'idb-hit', key, payload: decodeEntry(key, rec) })
    let out = 'pending'
    w.pf.prepareForDisplay('CCK', '5', { ...SESS, need: 10 }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(200)
    expect(w.asks(), 'the switch\'s own ask rode the full read').toEqual(['full', 'since'])
    expect(out).toBe('current')
    expect(w.pf.prepareSettledOf('CCK', '5', SESS)?.by).toBe('since')
  })

  it('N3 while the race waits: `asking` names the full read and nothing has settled; an own full answer settles it as "full"', async () => {
    vi.setSystemTime(et(11, 2, 10) * 1000)
    const w = page()
    let out = 'pending'
    w.pf.prepareForDisplay('NEW', '5', { ...SESS, need: 10 }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(300)
    const a = w.pf.prepareWaitOf('NEW', '5', SESS)
    expect(a?.on).toBe('race')
    expect(a.asking).toBe('full')
    expect(a.settledBy).toBe(null)
    await w.releaseFull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(out).toBe('current')
    const st = w.pf.prepareSettledOf('NEW', '5', SESS)
    expect(st?.by).toBe('full')
    expect(Number.isFinite(st.ms) && st.ms >= 0).toBe(true)
  })

  it('C1 CONTROL: a held copy SHORT of the view, topped up by its since= tail, waits for the full read', async () => {
    const rec = await savedCopy('SHT')
    vi.setSystemTime(et(11, 2, 10) * 1000)
    const w = page()
    reloadAt(w, 'SHT', rec, 300)
    let out = 'pending'
    w.pf.prepareForDisplay('SHT', '5', { ...SESS, need: 40 }).then((o) => { out = o })   // 18 rows held: short of 40
    await vi.advanceTimersByTimeAsync(HYDRATE_WAIT_MS + 320)
    expect(w.asks(), 'NON-VACUITY: the since= tail went beside the full read').toEqual(['full', 'since'])
    expect(w.store.peek(w.key('SHT')).bars.at(-1).t, 'NON-VACUITY: the tail landed').toBe(NOW_LAST)
    await vi.advanceTimersByTimeAsync(1000)
    expect(out, 'a copy short of the view was committed').toBe('pending')
    await w.releaseFull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(out).toBe('current')
    expect(w.pf.prepareSettledOf('SHT', '5', SESS)?.by).toBe('full')
  })

  it('C2 CONTROL: a since= tail of ANOTHER history_rev proves nothing: the prepare waits for the full read', async () => {
    const rec = await savedCopy('REV')
    vi.setSystemTime(et(11, 2, 10) * 1000)
    const w = page({ since: (sym, s) => answer(sym, rowsBetween(s + 1, NOW_LAST), { historyRev: 8 }), full: (sym) => answer(sym, rowsBetween(et(9, 30), NOW_LAST), { historyRev: 8 }) })
    reloadAt(w, 'REV', rec, 300)
    let out = 'pending'
    w.pf.prepareForDisplay('REV', '5', { ...SESS, need: 10 }).then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(HYDRATE_WAIT_MS + 320)
    expect(w.asks(), 'NON-VACUITY: the since= tail went beside the full read').toEqual(['full', 'since'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(out, 'a copy of another history was committed').toBe('pending')
    await w.releaseFull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(w.asks(), 'the tail of another history voided the full read in flight: a second full read').toEqual(['full', 'since'])
    expect(out).toBe('current')
    expect(w.store.peek(w.key('REV')).historyRev).toBe(8)
  })
})
