// ⭐⭐ (2026-12-14, the live-market sweep at 16:33 UTC: every slow GRID timeframe press, 107-901 ms, held
// `empty+behind+unanswered` 1.3-3.5 s after its symbol showed) THE SHOWN SYMBOL'S OTHER TIMEFRAMES STAY CURRENT
// (prefetch.keepTails): a chart names its symbol's other intraday timeframes, and each one's `since=` tail is asked once
// its bucket has been open a moment, then once per bucket roll, inside a small paced budget. Through the real store and
// facade (as prefetch.tailAhead.test.js):
//   KT1 a copy the switch's clock passes but a TIMEFRAME PRESS holds (it ends at the last closed bucket, no forming row) is
//       asked (CONTROL: tailAhead alone asks nothing for it)
//   KT2 ONE ask per key per bucket, a FAILED one included; the next roll asks again (after its lag)
//   KT3 released (the chart left the symbol or timeframe): the next roll asks nothing
//   KT4 only for TAIL_ACTIVE_MS after the chart last named it
//   KT5 CONTROLS: nothing off hours; nothing on a hidden page
//   KT6 at most KEEP_TAILS_INFLIGHT of its own at once (the rest KEEP_TAIL_RETRY_MS later), so a typed ticker's tail ahead
//       still finds a TAIL_AHEAD_MAX slot
//   KT7 a key asked right after its bucket rolled waits for the server's write lag (KEEP_TAIL_LAG_MIN_MS)
//   TW1 tailWarmed: the tail asked ahead proves the copy current (the press paints it): true once answered in this bucket,
//       false before, false once its forming row is older than DEV_STALE_MS
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session (the 5m bucket 10:00 forms)
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000  // Tue 21:00 ET: no session runs
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')
  localStorage.setItem('uct.barsHistory.enabled', '0')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version'); localStorage.removeItem('uct.barsHistory.enabled') })

async function boot(opts = {}, modeFor = undefined) {
  vi.resetModules()
  const server = installFakeBarsServer(modeFor ? { modeFor } : undefined)
  const { createBarStore } = await import('./index')
  const P = await import('./prefetch')
  const idb = await import('../../utils/barsIDB')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = P.createPrefetch({ store, tickerMeta: () => {}, random: () => 0, ...opts })
  // a saved copy of `tf` ending at the bucket that held 09:57:20 (5m: 09:55, the last closed one at 10:02:20; no forming row)
  const save = (sym, tf) => idb.idbPutMonotonic(sym, tf, intradayRows(Number(tf), Math.floor(NOW / 1000) - 300))
  return { server, store, pf, P, save }
}
const bars = (calls, tf) => calls.filter((c) => c.url.startsWith('/api/bars/') && c.q.tf === tf)
const syms = (calls, tf) => bars(calls, tf).map((c) => c.q.sym)
const all = (calls) => calls.filter((c) => c.url.startsWith('/api/bars/')).map((c) => `${c.q.sym}_${c.q.tf}`)
/** Let the hydrate and the ask leave, then answer everything. */
const settle = async (w) => { await vi.advanceTimersByTimeAsync(50); await w.server.drain() }

describe('the shown symbol\'s other timeframes: their tails kept current (keepTails)', () => {
  it('KT1 a copy the press would hold is asked (CONTROL: the switch tail alone asks nothing for it)', async () => {
    const w = await boot()
    await w.save('KEPA', '5')
    await expect(w.pf.tailAhead('KEPA', '5')).resolves.toBe(false)
    await settle(w)
    expect(syms(w.server.calls, '5'), 'CONTROL: the switch\'s clock passes this copy').toEqual([])
    w.pf.keepTails('KEPA', ['5'])
    await settle(w)
    expect(syms(w.server.calls, '5'), 'the press\'s rule: no forming row, so it is asked').toEqual(['KEPA'])
    expect(bars(w.server.calls, '5')[0].q.since, 'a since= tail, never a page').not.toBe(null)
    expect(bars(w.server.calls, '5')[0].q.warm, 'never a shed-able warm').toBe(false)
  })

  it('KT2 one ask per key per bucket, a failed one included; the next roll asks again', async () => {
    let mode = 'fail'
    const w = await boot({}, () => mode)
    await w.save('KEPB', '5')
    w.pf.keepTails('KEPB', ['5'])
    await settle(w)
    expect(syms(w.server.calls, '5'), '(precondition) asked, and it failed').toEqual(['KEPB'])
    mode = 'ok'
    w.pf.keepTails('KEPB', ['5'])                  // another chart names it, the same bucket
    await vi.advanceTimersByTimeAsync(30_000)      // 10:02:50, still the 10:00 bucket
    await settle(w)
    expect(syms(w.server.calls, '5'), 'asked twice in one bucket').toEqual(['KEPB'])
    await vi.advanceTimersByTimeAsync(140_000)     // past 10:05 + KEEP_TAIL_LAG_MIN_MS
    await settle(w)
    expect(syms(w.server.calls, '5'), 'the next bucket asks again').toEqual(['KEPB', 'KEPB'])
  })

  it('KT3 released: the next roll asks nothing', async () => {
    const w = await boot()
    await w.save('KEPC', '5')
    const ctl = new AbortController()
    w.pf.keepTails('KEPC', ['5'], { signal: ctl.signal })
    await settle(w)
    expect(syms(w.server.calls, '5')).toEqual(['KEPC'])
    ctl.abort()
    await vi.advanceTimersByTimeAsync(170_000)
    await settle(w)
    expect(syms(w.server.calls, '5'), 'a released key is not asked at the roll').toEqual(['KEPC'])
  })

  it('KT4 only for TAIL_ACTIVE_MS after the chart last named it', async () => {
    const w = await boot()
    const { TAIL_ACTIVE_MS } = w.P
    expect(TAIL_ACTIVE_MS).toBe(180_000)
    await w.save('KEPD', '5')
    w.pf.keepTails('KEPD', ['5'])
    await settle(w)
    await vi.advanceTimersByTimeAsync(170_000)     // 10:05:10: inside the window, the roll asks
    await settle(w)
    expect(syms(w.server.calls, '5')).toEqual(['KEPD', 'KEPD'])
    await vi.advanceTimersByTimeAsync(300_000)     // 10:10:10: the window ended at 10:05:20
    await settle(w)
    expect(syms(w.server.calls, '5'), 'nothing past the window').toEqual(['KEPD', 'KEPD'])
  })

  it('KT5 CONTROLS: nothing off hours, nothing on a hidden page', async () => {
    vi.setSystemTime(NIGHT)
    const night = await boot()
    await night.save('KEPE', '5')
    night.pf.keepTails('KEPE', ['5'])
    await settle(night)
    expect(all(night.server.calls)).toEqual([])
    vi.setSystemTime(NOW)
    const hidden = await boot({ visible: () => false })
    await hidden.save('KEPF', '5')
    hidden.pf.keepTails('KEPF', ['5'])
    await settle(hidden)
    expect(all(hidden.server.calls)).toEqual([])
  })

  it('KT6 at most KEEP_TAILS_INFLIGHT of its own at once; a typed ticker's tail ahead still finds a slot', async () => {
    const w = await boot()
    const { TAIL_AHEAD_MAX, KEEP_TAILS_INFLIGHT, KEEP_TAIL_RETRY_MS } = w.P
    expect([TAIL_AHEAD_MAX, KEEP_TAILS_INFLIGHT]).toEqual([4, 2])
    for (const tf of ['1', '5', '15']) await w.save('KEPG', tf)
    for (const tf of ['1', '5']) await w.save('KEPH', tf)
    await w.save('TYPD', '1')
    w.pf.keepTails('KEPG', ['1', '5', '15'])
    w.pf.keepTails('KEPH', ['1', '5'])
    await vi.advanceTimersByTimeAsync(50)
    expect(w.server.open().length, 'at most KEEP_TAILS_INFLIGHT of its own').toBe(2)
    const typed = w.pf.tailAhead('TYPD', '1', { lane: 'typed' })
    await vi.advanceTimersByTimeAsync(50)
    expect(syms(w.server.open(), '1'), 'the typed ticker's tail leaves beside them').toContain('TYPD')
    await w.server.drain()
    await expect(typed).resolves.toBe(true)
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(KEEP_TAIL_RETRY_MS + 50); await w.server.drain() }
    expect(all(w.server.calls).filter((k) => !k.startsWith('TYPD')).sort(), 'the rest, paced').toEqual(['KEPG_1', 'KEPG_15', 'KEPG_5', 'KEPH_1', 'KEPH_5'])
  })

  it('KT7 right after its bucket rolled a key waits for the server\'s write lag', async () => {
    vi.setSystemTime((OPEN + 35 * 60 + 1) * 1000)   // 10:05:01: the 5m bucket opened a second ago
    const w = await boot()
    const { KEEP_TAIL_LAG_MIN_MS } = w.P
    await w.save('KEPI', '5')
    w.pf.keepTails('KEPI', ['5'])
    await settle(w)
    expect(syms(w.server.calls, '5'), 'not inside the lag').toEqual([])
    await vi.advanceTimersByTimeAsync(KEEP_TAIL_LAG_MIN_MS)
    await settle(w)
    expect(syms(w.server.calls, '5')).toEqual(['KEPI'])
  })

  it('TW1 tailWarmed: true once a tail asked ahead answered in this bucket; false before, and once its forming row is stale', async () => {
    const w = await boot()
    const { DEV_STALE_MS } = w.P
    await w.save('KEPJ', '5')
    w.pf.keepTails('KEPJ', ['5'])
    await vi.advanceTimersByTimeAsync(50)
    expect(w.pf.tailWarmed('KEPJ', '5'), 'not answered yet').toBe(false)
    await w.server.drain()
    expect(w.pf.tailWarmed('KEPJ', '5'), 'answered in this bucket, its forming row fresh').toBe(true)
    expect(w.pf.tailWarmed('KEPJ', '5', { viewWindow: { to: 1 } }), 'never a window').toBe(false)
    await vi.advanceTimersByTimeAsync(DEV_STALE_MS + 1000)
    expect(w.pf.tailWarmed('KEPJ', '5'), 'its forming row is now the bucket as it was').toBe(false)
  })
})
