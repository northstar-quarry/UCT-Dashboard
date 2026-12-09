// WITH NO SESSION RUNNING, THE FRONTIER IS THE LAST CLOSE (2026-12-08, review of #4348). On a weekend, a holiday and before
// the open the clock expects no bucket of today (marketSession expectedLatestCompletedBar: null), and `_bucketsBehind` read
// 0: a thin name warmed on Friday at 14:00 (its tail `verified` then, the store calling it current) and left open painted
// on Saturday, or at 02:00 on any weekday, without 14:00-16:00. Now its buckets are counted at the view's last close (the
// regular 16:00, the half day's 13:00, the extended 20:00), so the switch asks; a copy that reaches that close, or that
// the server proved through it (the switch's own answer, landed after the close: _ownGrace), still paints at once.
// Through the real store and prefetch facade, the real NYSE calendar.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, HANDOFF_PAINTS } from './prefetch'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

/** Unix s of ET wall time (EST: every date below is after 2026-11-01). */
const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000
}
const bar = (t) => ({ t, o: 10, h: 10.1, l: 9.9, c: 10.05, v: 100 })
/** 5m rows of `iso` every 20 minutes from `from` through `last` (ET minutes of the day). */
const rows = (iso, from, last) => {
  const out = []
  for (let m = from; m <= last; m += 20) out.push(bar(et(iso, Math.floor(m / 60), m % 60)))
  return out
}
const hm = (h, m) => h * 60 + m

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The copy warmed at `warmedAt` (the list's warm: no own grace) with `bars` and the server's proof `vt` (`verified`),
 *  read at `readAt`. `ask: 'own'` asks it as the switch does instead. */
async function copy({ warmedAt, readAt, bars, vt, ext = false, ask = 'warm' }) {
  vi.setSystemTime(warmedAt * 1000)
  const request = vi.fn(async () => ({
    ticker: 'QTHN', tf: '5', bars, contract: 1, grid: 'eth-clock', session: ext ? 'eth' : 'rth',
    cache_key: 'b1:QTHN:5:eth-clock', series_rev: 9000, history_rev: 1, verified_through: vt,
    complete_through: bars[bars.length - 1].t + 300, tail_status: 'verified', developing: null,
  }))
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => ext })
  const key = pf.keyFor('QTHN', '5', { showExtended: ext })
  if (ask === 'own') pf.prepareForDisplay('QTHN', '5', { showExtended: ext })
  else pf.prefetchBars(['QTHN'], '5', { urgent: true })
  await vi.advanceTimersByTimeAsync(600)
  expect(request, 'NON-VACUITY: the copy was answered').toHaveBeenCalledTimes(1)
  expect(store.peek(key).bars.at(-1).t).toBe(bars.at(-1).t)
  if (readAt !== warmedAt) {
    vi.setSystemTime(readAt * 1000)
    store.registry.tick()   // (the store's own re-read of the status at the new hour)
  }
  // (the store itself calls the copy paintable: only the frontier rule stands between it and the switch's paint)
  expect(HANDOFF_PAINTS, 'NON-VACUITY: the store calls the copy paintable').toContain(store.peek(key).status)
  const paints = () => pf.peekDisplayable('QTHN', '5', { showExtended: ext })
  return { pf, store, request, key, paints }
}

describe('no session running: a copy short of the last close is behind, and the switch asks', () => {
  it('warmed Friday 14:00 (verified then), read Saturday noon: not painted; the prepare asks', async () => {
    const w = await copy({ warmedAt: et('2026-12-04', 14, 0, 30), readAt: et('2026-12-05', 12, 0),
      bars: rows('2026-12-04', hm(9, 30), hm(13, 50)), vt: et('2026-12-04', 14, 0) })
    expect(w.paints()).toBe(false)
    w.pf.prepareForDisplay('QTHN', '5')
    await vi.advanceTimersByTimeAsync(600)
    // (its own answer, still short with no proof, is asked once more in full: _reaskWhole)
    expect(w.request.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('overnight on a weekday (Monday 14:00 copy, read Tuesday 02:00 and 09:00, before the open): not painted', async () => {
    for (const readAt of [et('2026-12-08', 2, 0), et('2026-12-08', 9, 0)]) {
      const w = await copy({ warmedAt: et('2026-12-07', 14, 0, 30), readAt,
        bars: rows('2026-12-07', hm(9, 30), hm(13, 50)), vt: et('2026-12-07', 14, 0) })
      expect(w.paints(), `read at ${readAt}`).toBe(false)
    }
  })

  it('a holiday (Wednesday 14:00 copy, read on Thanksgiving noon): not painted', async () => {
    const w = await copy({ warmedAt: et('2026-11-25', 14, 0, 30), readAt: et('2026-11-26', 12, 0),
      bars: rows('2026-11-25', hm(9, 30), hm(13, 50)), vt: et('2026-11-25', 14, 0) })
    expect(w.paints()).toBe(false)
  })

  it('the half day (Fri 11-27, 13:00 close): a noon copy read Saturday is behind; one reaching 12:55 is at the close', async () => {
    const short = await copy({ warmedAt: et('2026-11-27', 12, 0, 30), readAt: et('2026-11-28', 12, 0),
      bars: rows('2026-11-27', hm(9, 30), hm(11, 50)), vt: et('2026-11-27', 12, 0) })
    expect(short.paints()).toBe(false)
    const whole = await copy({ warmedAt: et('2026-11-27', 13, 5), readAt: et('2026-11-28', 12, 0),
      bars: [...rows('2026-11-27', hm(9, 30), hm(12, 30)), bar(et('2026-11-27', 12, 55))], vt: et('2026-11-27', 13, 5) })
    expect(whole.paints(), 'the half day closes at 13:00, not 16:00').toBe(true)
  })

  it('the EXTENDED view after 20:00 (read Saturday): it must reach 20:00; the regular close is not enough', async () => {
    const rth = await copy({ warmedAt: et('2026-12-04', 16, 10), readAt: et('2026-12-05', 12, 0), ext: true,
      bars: rows('2026-12-04', hm(9, 35), hm(15, 55)), vt: et('2026-12-04', 16, 5) })
    expect(rth.paints()).toBe(false)
    const ext = await copy({ warmedAt: et('2026-12-04', 20, 5), readAt: et('2026-12-05', 12, 0), ext: true,
      bars: rows('2026-12-04', hm(16, 15), hm(19, 55)), vt: et('2026-12-04', 20, 5) })
    expect(ext.paints()).toBe(true)
  })
})

describe('controls: what still paints at once', () => {
  it('a copy whose rows reach the close (15:55 bar), read Saturday: painted, and the prepare asks nothing', async () => {
    const w = await copy({ warmedAt: et('2026-12-04', 16, 5), readAt: et('2026-12-05', 12, 0),
      bars: rows('2026-12-04', hm(9, 35), hm(15, 55)), vt: et('2026-12-04', 16, 5) })
    expect(w.paints()).toBe(true)
    expect(await w.pf.prepareForDisplay('QTHN', '5')).toBe('current')
    expect(w.request).toHaveBeenCalledTimes(1)
  })

  it("a thin copy the server proved through the close (the switch's own answer, Saturday): painted at once", async () => {
    const sat = et('2026-12-05', 12, 0)
    const w = await copy({ warmedAt: sat, readAt: sat, ask: 'own',
      bars: rows('2026-12-04', hm(9, 30), hm(13, 50)), vt: et('2026-12-04', 20, 0) })
    expect(w.paints()).toBe(true)
  })
})
