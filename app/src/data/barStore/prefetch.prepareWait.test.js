// (diagnostics, 2026-12-09: the 12-09 miss ledger's 4 s hangs, FBLLU 4016 ms and LTGR 4026 ms) WHICH AWAIT THE INTRADAY
// PREPARE SITS ON (prefetch.prepareWaitOf): the switch's record reads it at its commit, so a hang names the await that held
// it. Real store, network and facade; synthetic prices.
//   A1 a request the server has not answered: the prepare sits on 'race' (its own request against a local copy and the
//      lake), for as long as it has waited, and the key unanswered
//   A2 a prepare that reported: nothing (null)
//   A3 nothing prepared, or no key: null
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm) / 1000 }
const NOW = et('2026-12-08', 11, 2) * 1000                     // Tue 11:02 ET, the session running
const LAST = et('2026-12-08', 10, 55)
const bar = (t) => ({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 1000 })
const rows = (n) => Array.from({ length: n }, (_, i) => bar(LAST - (n - 1 - i) * 300))
const answer = (sym, bars) => ({
  ticker: sym, tf: '5', bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:5:eth-clock`,
  series_rev: 7000, history_rev: 7, verified_through: LAST + 300, complete_through: LAST + 300, tail_status: 'current', developing: null,
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function page(serve) {
  const request = vi.fn(async (url) => serve(String(url)))
  const store = createBarStore({
    request, history: { olderBars: async () => { throw new Error('lake down') } },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {} }), request }
}
const SESS = { showExtended: false }

describe('prefetch.prepareWaitOf: the await the intraday prepare sits on', () => {
  it('A1 a request not answered: on "race", its age, the key unanswered', async () => {
    const w = page(() => new Promise(() => {}))
    w.pf.prepareForDisplay('HNG', '5', { ...SESS, need: 10 })
    await vi.advanceTimersByTimeAsync(300)
    expect(w.request, 'NON-VACUITY: the request left').toHaveBeenCalled()
    const a = w.pf.prepareWaitOf('HNG', '5', SESS)
    expect(a?.on).toBe('race')
    expect(a.answered).toBe(false)
    await vi.advanceTimersByTimeAsync(3000)
    const b = w.pf.prepareWaitOf('HNG', '5', SESS)
    expect(b.on).toBe('race')
    expect(b.ms, 'the age runs on the same await').toBeGreaterThanOrEqual(a.ms)
  })

  it('A2 a prepare that reported: null', async () => {
    const w = page(() => answer('OK', rows(40)))
    const p = w.pf.prepareForDisplay('OK', '5', { ...SESS, need: 10 })
    await vi.advanceTimersByTimeAsync(3000)
    await p
    expect(w.pf.prepareWaitOf('OK', '5', SESS)).toBeNull()
  })

  it('A3 nothing prepared, or no key: null', () => {
    const w = page(() => new Promise(() => {}))
    expect(w.pf.prepareWaitOf('NONE', '5', SESS)).toBeNull()
    expect(w.pf.prepareWaitOf('', '5', SESS)).toBeNull()
  })
})
