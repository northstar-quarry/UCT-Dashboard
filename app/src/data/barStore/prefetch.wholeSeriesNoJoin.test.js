// ⭐⭐ (2026-12-14, the live-market sweep of 12-14: 72 slow switches on thin and young names, p50 268 ms, every one of them held on
// the history lake's join, `wait=join`) A COPY PROVED THE NAME'S WHOLE SERIES NEVER WAITS ON THE LAKE. The prepare waited up to
// LAKE_JOIN_WAIT_MS on the lake's load for a copy SHORT of the view (prefetch _deviceWon / _joined), though the copy already
// reached the series' oldest row the server stated (`series_from`: the device pack's, or a full answer's): nothing older exists
// for the lake to bring. Through the real store, network and prefetch; a fake device source, a lake load and a server that
// never answer (so any wait on them shows), all prices synthetic. Saturday, the device copy fresh through Friday's close.
//   J1 (red first) a short device copy its pack states whole: the prepare reports at once, never on the lake's bound
//   J2 CONTROL the same copy unstated: it still waits (the 12-09 rule: a short copy commits only on the proof)
//   J3 (red first) a short FULL answer stating its oldest row: reported at once, the lake's load still out
//   J4 CONTROL the same answer unstated: still waits (the pair is what shows the wait was the lake's: same server, same lake)
//   J5 (red first) a depth-only view: the lake load of a copy proved whole is not even begun · J5c CONTROL unstated: it is
// (2026-12-14) THE PROOF SURVIVES AN ANSWER THAT STATES NOTHING (reducer `wholeFrom`): a cold name's first full page never
// carries `series_from` (bars `_stamp_series_from`: only after a recorded deep fetch), and it wiped the device's statement
//   S1 (red first) a device copy stated whole, then a full answer with no `series_from`: still proved whole
//   S2 CONTROL a `filling` answer clears it; a full answer stating ANOTHER oldest row replaces it (and its rows do not reach it)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, LAKE_JOIN_WAIT_MS } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SAT = Date.UTC(2026, 10, 21, 20, 50)                 // Sat 2026-11-21 15:50 ET
const THU = '2026-11-19', FRI = '2026-11-20'
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const THROUGH = dayUnix(FRI) + 86400
const etOpen = (iso) => dayUnix(iso) + 14 * 3600 + 30 * 60
const px = (t) => { const i = (t / 60) % 23; const o = 50 + i / 4; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
/** every regular-session 5m bucket of `iso` */
const rth = (iso) => Array.from({ length: 78 }, (_, i) => { const t = etOpen(iso) + i * 300; return { t, ...px(t) } })
const DEV = [...rth(THU), ...rth(FRI)]                      // a young listing: two sessions, every bar there is
const FROM = DEV[0].t
const NEED = 2000                                           // a deep view: the copy is short of it
const RTH = { showExtended: false }

function fakeDevice(seriesFrom) {
  let cached = false
  const hit = () => ({ rows: DEV, through: THROUGH, savedAt: THROUGH * 1000, seriesFrom })
  return {
    peek: vi.fn((s, t) => (cached && s === 'NEWB' && t === '5' ? hit() : null)),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => {
      if (s !== 'NEWB' || t !== '5') { resolve(null); return }
      cached = true
      resolve(hit())
    }, 5))),
  }
}
const answer = (rows, extra = {}) => ({
  ticker: 'NEWB', tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NEWB:5:eth-clock',
  series_rev: 7000, history_rev: 7, verified_through: THROUGH, complete_through: THROUGH, tail_status: 'verified', developing: null, ...extra,
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(SAT) })
afterEach(() => { vi.useRealTimers() })

/** `device`: the fake device source (or null); `serve(url)`: the server (default: never answers); the lake's load never ends. */
function boot({ device = null, serve = () => new Promise(() => {}) } = {}) {
  const request = vi.fn((url) => serve(String(url)))
  const olderBars = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device, history: { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  return { store, pf, request, olderBars, key: keyOf({ sym: 'NEWB', tf: '5' }) }
}
/** the prepare's report and when it came (ms), stepping 10 ms up to `maxMs` */
async function reportOf(w, maxMs = 1500) {
  let out = 'PENDING'
  w.pf.prepareForDisplay('NEWB', '5', { ...RTH, need: NEED }).then((o) => { out = o }, () => { out = 'REJECTED' })
  let ms = 0
  for (; ms < maxMs && out === 'PENDING'; ms += 10) await vi.advanceTimersByTimeAsync(10)
  return { out, ms }
}

describe('a copy proved the whole series never waits on the lake (2026-12-14)', () => {
  it('J1 a short device copy its pack states whole: reported at once', async () => {
    const w = boot({ device: fakeDevice(FROM) })
    const r = await reportOf(w)
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the device copy is held').toBe('device')
    expect(w.pf.heldRows('NEWB', '5', { ...RTH, upTo: NEED }), 'NON-VACUITY: short of the view').toBeLessThan(NEED)
    expect(w.pf.holdsWholeSeries('NEWB', '5', RTH), 'NON-VACUITY: proved whole').toBe(true)
    expect(r.out).toBe('current')
    expect(r.ms, 'waited on the lake that can bring nothing older').toBeLessThan(LAKE_JOIN_WAIT_MS / 2)
    w.store.dispose?.()
  })
  it('J2 CONTROL the same copy unstated: not reported short (it waits for the rows, or the proof)', async () => {
    const w = boot({ device: fakeDevice(null) })
    const r = await reportOf(w, LAKE_JOIN_WAIT_MS + 200)
    expect(w.store.peek(w.key)?.source, 'NON-VACUITY: the device copy is held').toBe('device')
    expect(w.pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    expect(r.out).toBe('PENDING')
    w.store.dispose?.()
  })
  const SHORT = rth(FRI).slice(0, 14)                         // a listing's first 14 bars: all the series there is
  it('J3 a short full answer stating its oldest row: reported at once, the lake still out', async () => {
    const w = boot({ serve: async () => answer(SHORT, { series_from: SHORT[0].t }) })
    const r = await reportOf(w)
    expect(w.store.peek(w.key)?.bars.length, 'NON-VACUITY: the answer is held').toBe(14)
    expect(w.pf.holdsWholeSeries('NEWB', '5', RTH), 'NON-VACUITY: proved whole').toBe(true)
    expect(r.out).toBe('current')
    expect(r.ms, 'waited on the lake that can bring nothing older').toBeLessThan(LAKE_JOIN_WAIT_MS / 2)
    w.store.dispose?.()
  })
  it('J4 CONTROL the same answer unstated: still waits', async () => {
    const w = boot({ serve: async () => answer(SHORT) })
    const r = await reportOf(w, LAKE_JOIN_WAIT_MS - 100)
    expect(w.store.peek(w.key)?.bars.length, 'NON-VACUITY: the answer is held').toBe(14)
    expect(w.pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    expect(r.out).toBe('PENDING')
    w.store.dispose?.()
  })
  // (a view its first page would cover, `_depthOnly`: the lake's load begins only for rows short of it, and not for a copy proved
  // whole, which it could not add to)
  const depthOnly = async (seriesFrom) => {
    const w = boot({ device: fakeDevice(seriesFrom) })
    w.pf.prepareForDisplay('NEWB', '5', { ...RTH, need: 300 }).catch(() => {})
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.pf.heldRows('NEWB', '5', { ...RTH, upTo: 300 }), 'NON-VACUITY: short of the view').toBeLessThan(300)
    return w
  }
  it('J5 a depth-only view, the short device copy proved whole: the lake load is never begun', async () => {
    const w = await depthOnly(FROM)
    expect(w.olderBars).not.toHaveBeenCalled()
    w.store.dispose?.()
  })
  it('J5c CONTROL the same copy unstated: its lake load begins', async () => {
    const w = await depthOnly(null)
    expect(w.olderBars).toHaveBeenCalled()
    w.store.dispose?.()
  })
})

describe('the proof survives a full answer that states nothing (2026-12-14)', () => {
  const held = async () => {
    const w = boot({ device: fakeDevice(FROM) })
    w.pf.deviceWarm('NEWB', '5')
    await vi.advanceTimersByTimeAsync(10)
    expect(w.store.peek(w.key).wholeFrom, 'NON-VACUITY: the device stated it').toBe(FROM)
    return w
  }
  const full = (w, extra) => w.store.registry.dispatch(w.key, { type: ACTION.REST_FULL, key: w.key, payload: answer(DEV, extra) })
  it('S1 a device copy stated whole, then a full answer with no series_from: still proved whole', async () => {
    const w = await held()
    full(w, {})
    const s = w.store.peek(w.key)
    expect(s.restSeen, 'NON-VACUITY: the answer landed').toBe(true)
    expect(s.wholeFrom).toBe(FROM)
    expect(w.pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(true)
    w.store.dispose?.()
  })
  it('S2 CONTROL a filling answer clears it; one stating another oldest row replaces it', async () => {
    const a = await held()
    full(a, { filling: true })
    expect(a.store.peek(a.key).restSeen, 'NON-VACUITY: the answer landed').toBe(true)
    expect(a.store.peek(a.key).wholeFrom).toBeNull()
    expect(a.pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    a.store.dispose?.()
    const b = await held()
    full(b, { series_from: FROM - 7 * 86400 })                 // the server holds a week older than the rows: a cut answer
    expect(b.store.peek(b.key).wholeFrom).toBe(FROM - 7 * 86400)
    expect(b.pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    b.store.dispose?.()
  })
})
