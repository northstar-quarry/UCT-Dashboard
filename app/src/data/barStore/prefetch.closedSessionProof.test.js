// ⭐⭐ (2026-12-13, the extended-hours sweep on Saturday 2026-12-12, run 22-03-33-083Z: three 4 s hangs on a /charts board)
// A CLOSED SESSION'S ANSWER, ASKED AFTER IT CLOSED, IS PROOF ENOUGH (prefetch.newestBarWhy). ADBE 1m (click, i=156) and AEHR 5m
// (typed, i=1067) were held 'behind:no-proof', PENN 1m (click, i=1763) 'behind:proof-short': each copy's tail at 19:58 ET
// Friday, the 19:59 bar never traded, the server's answer back in ~50 ms, and the switch held to its 4 s hang guard because
// recheckBehind asks nothing once the session is over. Nothing of Friday's session was still coming.
//   S1 Saturday, no proof (ADBE / AEHR): settled, the switch may paint the answer (red on master: 'no-proof')
//   S2 Saturday, a proof that stops short of the close (PENN): settled (red on master: 'proof-short')
//   S3 Saturday, a name that printed in every bar, proved into the last minute: settled too (red on master: 'active')
//   L1 CONTROL in a RUNNING session (pre-market, the bar just closed): no proof still refuses ('no-proof'); L1b the same 90 s
//      after a 5m roll (red if the rule forgets that the session must be over)
//   L2 CONTROL the session over, but the answer came BEFORE its close plus the proof lag: still refused, however late it is read
//   L3 CONTROL the session over, the answer only a few seconds past the close: still refused
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, CLOSED_ANSWER_SETTLE_MS } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm, ss = 0) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000 }
const SAT = et('2026-12-12', 17, 3, 33)                        // the sweep's run: Saturday 17:03 ET
const FRI_CLOSE = et('2026-12-11', 20, 0)                      // the extended session's close
const TAIL = et('2026-12-11', 19, 58)                          // the copies' last bar: 19:59 never traded
const rowsOf = (n, stepS, last, every = false) => Array.from({ length: n }, (_, i) => ({ t: last - (n - 1 - i) * stepS, o: 10, h: 10.2, l: 9.9, c: 10.1, v: every ? 100 + i : 100 }))
const EXT = { showExtended: true }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function page({ tf = '1', vt = null, last = TAIL, n = COVER_ROWS + 100 } = {}) {
  const step = Number(tf) * 60
  const end = last - (last % step)
  const request = vi.fn(async (url) => ({ ticker: 'QUIET', tf, bars: /[?&]since=/.test(String(url)) ? [] : rowsOf(n, step, end), contract: 1, grid: 'eth-clock',
    session: 'eth', cache_key: `b1:QUIET:${tf}:eth-clock`, series_rev: 7000, history_rev: 7, verified_through: vt,
    complete_through: null, tail_status: 'unverified', retry_after: 4, developing: null }))
  const store = createBarStore({
    request, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { pf, store, request }
}
async function prepared(at, o = {}) {
  vi.setSystemTime(at * 1000)
  const w = page(o)
  let out = 'PENDING'
  w.pf.prepareForDisplay('QUIET', o.tf || '1', { ...EXT, need: COVER_ROWS }).then((x) => { out = x })
  await vi.advanceTimersByTimeAsync(1500)
  const tf = o.tf || '1'
  return { ...w, out: () => out, why: () => w.pf.newestBarWhy('QUIET', tf, EXT), ok: () => w.pf.onlyNewestUnproven('QUIET', tf, EXT) }
}

describe("a closed session's answer asked after it closed", () => {
  it('S1 Saturday, no proof (ADBE 1m, AEHR 5m): settled, the answer may be shown', async () => {
    for (const [tf, last] of [['1', TAIL], ['5', et('2026-12-11', 19, 50)]]) {   // (AEHR 5m: its tail 19:50, the 19:55 bar missing)
      const w = await prepared(SAT, { tf, last })
      expect(w.out(), `non-vacuity ${tf}: answered`).not.toBe('PENDING')
      expect(w.pf.peekDisplayable('QUIET', tf, EXT), `non-vacuity ${tf}: the copy reads behind`).toBe(false)
      expect(w.why(), tf).toBe(null)
      expect(w.ok(), tf).toBe(true)
    }
  })
  it('S2 Saturday, a proof that stops short of the close (PENN 1m): settled', async () => {
    const w = await prepared(SAT, { vt: et('2026-12-11', 19, 50) })
    expect(w.why()).toBe(null)
  })
  it('S3 Saturday, a name that printed in every bar: settled too', async () => {
    const w = await prepared(SAT, { vt: FRI_CLOSE - 30 })        // proved into its last minute: master refused it 'active'
    expect(w.why()).toBe(null)
  })
})

describe('the proof rules stand wherever a bar could still land', () => {
  it('L1 CONTROL a running session (pre-market, 21 s after the 1m roll): no proof still refuses', async () => {
    const now = et('2026-12-08', 5, 50, 21)
    const w = await prepared(now, { last: et('2026-12-07', 15, 59) })
    expect(w.out(), 'non-vacuity: answered').not.toBe('PENDING')
    expect(w.why()).toBe('no-proof')
    expect(w.ok()).toBe(false)
  })
  it('L1b CONTROL a running session, the answer long after the 5m roll: a bar could still land, still refused', async () => {
    const now = et('2026-12-08', 5, 51, 30)                      // 90 s after the 05:50 roll of a 5m view
    const w = await prepared(now, { tf: '5', last: et('2026-12-07', 15, 55) })
    expect(w.out(), 'non-vacuity: answered').not.toBe('PENDING')
    expect(w.why()).toBe('no-proof')
  })
  it('L2 CONTROL the answer came before the close plus the proof lag: still refused, however late it is read', async () => {
    const w = await prepared(FRI_CLOSE - 20)                     // answered at 19:59:40 ET Friday
    vi.setSystemTime((FRI_CLOSE + 30) * 1000)                    // the session is over
    expect(w.why()).toBe('no-proof')
    vi.setSystemTime(SAT * 1000)                                 // and read on Saturday: the answer is still the pre-close one
    expect(w.why()).toBe('no-proof')
  })
  it('L3 CONTROL the session over, the answer only seconds past its close: still refused; past the lag, settled', async () => {
    const w = await prepared(FRI_CLOSE + 10)
    expect(w.why()).toBe('no-proof')
    const later = await prepared(FRI_CLOSE + CLOSED_ANSWER_SETTLE_MS / 1000 + 5)
    expect(later.why()).toBe(null)
  })
})
