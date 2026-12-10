// ⛔⛔ (2026-12-10, the extended-hours sweep: about 20 switches of 717 froze 4 s, nearly all quiet names before the open) ONLY
// THE NEWEST CLOSED BAR OF A QUIET NAME'S ANSWER IS UNPROVED (prefetch.onlyNewestUnproven). The server's proof of "no trade"
// trails its clock by 30 s (bars_live_store LIVE_LATE_S), so for 30 s after each bar closes such an answer says `unverified`
// and reads behind the clock. Measured on production 10:53:21Z: FTI 1m, newest bar 16:00 the day before, verified_through
// 10:52:51; verified nine seconds later.
//   R1 the cause, pinned: the prepare reports it ('authoritative'), and peekDisplayable still refuses it
//   R2 only its newest bar is unproved: true · R3 5m the same · R4 a proof two bars short: false · R5 none: false
//   R6 a saved copy, no server answer: false · R7 a failed answer: false
//   R8 a dated window, read once: nothing older is coming once answered; not while it is `filling`
// Real store, network, persist and facade; synthetic prices.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm, ss = 0) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000 }
const NOW = et('2026-12-08', 5, 50, 21)                          // Tue 05:50:21 ET: pre-market, 21 s after the 1m and 5m rolls
const CLOSE = et('2026-12-07', 15, 59)                          // its last trade: Monday's last regular minute
const rowsOf = (n, stepS, last) => Array.from({ length: n }, (_, i) => ({ t: last - (n - 1 - i) * stepS, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 100 }))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers() })

const EXT = { showExtended: true }
function page({ tf = '1', vt = NOW - 30, fail = false, extra = {} } = {}) {
  const step = Number(tf) * 60
  const request = vi.fn(async (url) => {
    if (fail) throw Object.assign(new Error('500'), { status: 500 })
    return { ticker: 'QUIET', tf, bars: /[?&]since=/.test(String(url)) ? [] : rowsOf(COVER_ROWS + 100, step, CLOSE - (CLOSE % step)), contract: 1, grid: 'eth-clock',
      session: 'eth', cache_key: `b1:QUIET:${tf}:eth-clock`, series_rev: 7000, history_rev: 7, verified_through: vt,
      complete_through: null, tail_status: 'unverified', retry_after: 4, developing: null, ...extra }
  })
  const store = createBarStore({
    request, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { pf, store, request }
}
async function prepared(o = {}) {
  const w = page(o)
  let out = 'PENDING'
  w.pf.prepareForDisplay('QUIET', o.tf || '1', { ...EXT, need: COVER_ROWS }).then((x) => { out = x })
  await vi.advanceTimersByTimeAsync(1500)
  return { ...w, out: () => out, newest: () => w.pf.onlyNewestUnproven('QUIET', o.tf || '1', EXT) }
}

describe("a quiet name's answer inside the 30 s the server's proof trails", () => {
  it('R1 the cause: reported, covering the view, and refused by peekDisplayable', async () => {
    const w = await prepared()
    expect(w.out()).toBe('authoritative')   // (the server answered and has nothing newer)
    expect(w.pf.heldRows('QUIET', '1', { ...EXT, answered: true })).toBeGreaterThanOrEqual(COVER_ROWS)
    expect(w.pf.peekDisplayable('QUIET', '1', EXT)).toBe(false)
  })
  it('R2 only its newest closed bar is unproved', async () => { expect((await prepared()).newest()).toBe(true) })
  it('R3 the same on 5m', async () => { expect((await prepared({ tf: '5' })).newest()).toBe(true) })
  it('R4 CONTROL a proof two bars short: more than one bar could still land', async () => {
    const w = await prepared({ vt: NOW - 21 - 61 })             // the newest closed 1m bar opened at NOW - 21 - 60
    expect(w.out(), 'non-vacuity: reported').toBe('authoritative')
    expect(w.newest()).toBe(false)
  })
  it('R5 CONTROL no proof at all', async () => { expect((await prepared({ vt: null })).newest()).toBe(false) })
  it('R6 CONTROL a saved copy, no server answer', async () => {
    const w = page()
    const k = w.pf.keyFor('QUIET', '1', EXT)
    w.store.registry.dispatch(k, { type: ACTION.IDB_HIT, key: k, payload: { bars: rowsOf(700, 60, CLOSE), cache_key: 'b1:QUIET:1:eth-clock', history_rev: 7, series_rev: 900, verified_through: NOW } })
    expect(w.store.peek(k).bars.length, 'non-vacuity: the copy is held').toBe(700)
    expect(w.pf.onlyNewestUnproven('QUIET', '1', EXT)).toBe(false)
  })
  it('R7 CONTROL a failed answer', async () => { expect((await prepared({ fail: true })).newest()).toBe(false) })
})

describe('R8 a chart at a past date: its window is read once', () => {
  const W = { ...EXT, viewWindow: { to: CLOSE } }
  const ask = async (extra) => {
    const w = page({ extra })
    expect(w.pf.nothingOlder('QUIET', '1', W), 'CONTROL: before any answer').toBe(false)
    w.pf.prepareForDisplay('QUIET', '1', { ...W, need: 6000 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(w.pf.heldRows('QUIET', '1', { ...W, upTo: 6000 }), 'NON-VACUITY: answered, and short of the 6,000-row view').toBe(COVER_ROWS + 100)
    return w.pf.nothingOlder('QUIET', '1', W)
  }
  it('answered: nothing older is coming, however wide the view', async () => { expect(await ask()).toBe(true) })
  it('CONTROL `filling` (the server still fetching it): more is coming', async () => { expect(await ask({ filling: true })).toBe(false) })
})
