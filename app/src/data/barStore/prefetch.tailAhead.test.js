// ⭐⭐ (2026-12-14, the live pre-market sweep 08:05-08:30 ET: 81 of 89 typed switches over 60 ms, p50 221, every one with a
// chart on route `prepare` racing its own `since=` tail) THE SWITCH'S TAIL, ASKED AHEAD (prefetch.tailAhead). While a
// session runs, a saved copy the push stream has not fed is behind the clock (`_behindClock`), so the switch asks its tail
// and races it. The same request now leaves when the caller knows the name (a typed exact ticker, a rested row, a next
// row's copy), and the switch's own ask joins it. Through the real store and facade (as prefetch.typedStale.test.js):
//   A1 a saved copy behind the clock: one request leaves at once; Enter's prepare JOINS it (still one request) and paints
//   A2 CONTROL (the quiet session unchanged): off hours the same copy asks nothing ahead (Enter still asks for it)
//   A3 CONTROL: a copy that paints asks nothing
//   A4 a newer name on the lane abandons the older name's tail (its request is aborted)
//   A5 at most TAIL_AHEAD_MAX run at once
//   A6 the typed warm, its text held, does not ask a second time for a copy the tail ahead already brought to the clock
//   A7 the hover rest asks the tail of a HELD copy behind the clock (it asked nothing for a held copy before)
//   A8 the list's urgent next row asks it where the regular-hours re-ask (`_reaskNext`) does not run
//   A9 (B3b's rule, both paths) ONE ask per next row per bucket between this tail and `_reaskNext`: a next row whose tail
//      ahead FAILED is not asked again at the next press in the same bucket (a failure is no answer, so the
//      answered-in-this-bucket check cannot see it; the once-per-bucket record does)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000  // Tue 21:00 ET: no session runs (the extended one ended at 20:00)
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
  const { createPrefetch } = await import('./prefetch')
  const idb = await import('../../utils/barsIDB')
  const { keyOf } = await import('./types')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, ...opts })
  const known = (sym) => idb.idbPutMonotonic(sym, 'D', [{ t: '2026-11-09', o: 1, h: 1, l: 1, c: 1, v: 1 }])
  // a saved 1m copy through 10:00 at 10:02:20: one closed bucket behind the clock
  const saveBehind = (sym, tf = '1') => idb.idbPutMonotonic(sym, tf, intradayRows(Number(tf), Math.floor(NOW / 1000) - 140))
  return { server, store, pf, idb, known, saveBehind, keyOf }
}
/** The /api/bars requests of timeframe `tf` (never a history or lake read) */
const bars = (calls, tf) => calls.filter((c) => c.url.startsWith('/api/bars/') && c.q.tf === tf)
const syms = (calls, tf) => bars(calls, tf).map((c) => c.q.sym)

describe('the switch tail asked ahead', () => {
  it('A1 a saved copy behind the clock: its tail leaves at once, and Enter joins it (one request) and paints its answer', async () => {
    const w = await boot()
    await w.saveBehind('QQQX')
    const ahead = w.pf.tailAhead('QQQX', '1', { lane: 'typed' })
    await w.server.flush(80)
    expect(syms(w.server.open(), '1'), 'the tail is asked before Enter').toEqual(['QQQX'])
    expect(bars(w.server.open(), '1')[0].q.warm, 'never a shed-able warm').toBe(false)
    const enter = w.pf.prepareForDisplay('QQQX', '1')
    await w.server.flush(80)
    expect(syms(w.server.calls, '1'), 'Enter rides the request in flight, not a second fetch').toEqual(['QQQX'])
    await w.server.drain()
    await expect(enter).resolves.toBe('current')
    await expect(ahead).resolves.toBe(true)
    expect(syms(w.server.calls, '1')).toEqual(['QQQX'])
  })

  it('A2 CONTROL the quiet session: off hours the same copy asks nothing ahead (Enter still asks for it)', async () => {
    vi.setSystemTime(NIGHT)
    const w = await boot()
    await w.saveBehind('QQQN')
    await expect(w.pf.tailAhead('QQQN', '1', { lane: 'typed' })).resolves.toBe(false)
    await w.server.flush(80)
    expect(syms(w.server.calls, '1')).toEqual([])
    // NON-VACUITY: the copy IS one the switch asks for
    const enter = w.pf.prepareForDisplay('QQQN', '1')
    await w.server.flush(80)
    expect(syms(w.server.calls, '1')).toEqual(['QQQN'])
    await w.server.drain()
    await enter
  })

  it('A3 CONTROL a copy that paints (at the frontier) asks nothing', async () => {
    const w = await boot()
    await w.idb.idbPutMonotonic('IWMX', '1', intradayRows(1, Math.floor(NOW / 1000) - 60))
    await expect(w.pf.tailAhead('IWMX', '1', { lane: 'typed' })).resolves.toBe(false)
    await w.server.flush(80)
    expect(syms(w.server.calls, '1')).toEqual([])
  })

  it('A4 a newer name on the lane abandons the older name\'s tail', async () => {
    const w = await boot()
    await w.saveBehind('AAAX')
    await w.saveBehind('BBBX')
    const a = w.pf.tailAhead('AAAX', '1', { lane: 'typed' })
    await w.server.flush(80)
    expect(syms(w.server.open(), '1')).toEqual(['AAAX'])
    w.pf.tailAhead('BBBX', '1', { lane: 'typed' })
    await w.server.flush(80)
    expect(syms(w.server.open(), '1'), 'the older name\'s request is dropped').toEqual(['BBBX'])
    await w.server.drain()
    await expect(a).resolves.toBe(false)
  })

  it('A5 at most TAIL_AHEAD_MAX run at once', async () => {
    const w = await boot()
    const { TAIL_AHEAD_MAX } = await import('./prefetch')
    expect(TAIL_AHEAD_MAX).toBe(4)
    const names = ['B1X', 'B2X', 'B3X', 'B4X', 'B5X']
    for (const s of names) await w.saveBehind(s)
    const got = names.map((s) => w.pf.tailAhead(s, '1'))
    await w.server.drain()
    expect(await Promise.all(got)).toEqual([true, true, true, true, false])
    expect(syms(w.server.calls, '1').sort()).toEqual(['B1X', 'B2X', 'B3X', 'B4X'])
  })

  it('A6 the typed warm whose text then holds does not ask again for a copy the tail ahead brought to the clock', async () => {
    const w = await boot()
    await w.known('QQQT')
    await w.saveBehind('QQQT')
    let open
    const gate = new Promise((r) => { open = r })
    const warm = w.pf.warmTypedSymbol('QQQT', '1', { originGate: gate })
    await w.server.flush(80)
    expect(syms(w.server.calls, '1'), 'the warm waits on its gate').toEqual([])
    const ahead = w.pf.tailAhead('QQQT', '1', { lane: 'typed' })
    await w.server.drain()
    await expect(ahead).resolves.toBe(true)
    expect(syms(w.server.calls, '1')).toEqual(['QQQT'])
    open(true)
    await w.server.drain()
    await expect(warm).resolves.toBe('network')
    expect(syms(w.server.calls, '1'), 'one request for the one tail').toEqual(['QQQT'])
  })
})

describe('the list lanes ask it too, while a session runs', () => {
  // A 5m answer read at 10:02:20 (inside its 5-minute cooldown at 10:06:30, so no warm re-asks it on its own), one closed
  // bucket behind the clock once 10:05 has passed.
  async function heldThenRolled(w, sym) {
    const key = w.keyOf({ sym, tf: '5' })
    const first = w.pf.prefetch([key], { priority: 'urgent' })
    await w.server.drain()
    await first
    expect(syms(w.server.calls, '5')).toEqual([sym])
    vi.setSystemTime(NOW + (4 * 60 + 10) * 1000)    // 10:06:30
  }

  it('A7 the hover rest asks the tail of a HELD copy behind the clock', async () => {
    const w = await boot()
    await heldThenRolled(w, 'HOVX')
    w.pf.prefetchBarOnIntent('HOVX', '5')
    await vi.advanceTimersByTimeAsync(130)
    await w.server.drain()
    expect(syms(w.server.calls, '5')).toEqual(['HOVX', 'HOVX'])
    // ...once: a rest again in the same bucket, its answer landed, asks nothing more
    w.pf.prefetchBarOnIntent('HOVX', '5')
    await vi.advanceTimersByTimeAsync(130)
    await w.server.drain()
    expect(syms(w.server.calls, '5')).toEqual(['HOVX', 'HOVX'])
  })

  // `inSession: () => false` stands for the hours the regular-session next-row re-ask (`_reaskNext`) never covers (the
  // extended session's pre-market, where the 12-14 sweep ran): the fake server serves no pre-market rows to build one.
  it('A8 the list\'s urgent next row asks it where the regular-hours re-ask does not run', async () => {
    const w = await boot({ inSession: () => false })
    await heldThenRolled(w, 'ROWX')
    w.pf.prefetchBars(['ROWX'], '5', { urgent: true })
    await w.server.drain()
    expect(syms(w.server.calls, '5')).toEqual(['ROWX', 'ROWX'])
  })

  it('A9 a next row whose tail ahead FAILED is not asked again in the same bucket, by either path', async () => {
    let regular = false
    let mode = 'ok'
    const w = await boot({ inSession: () => regular }, () => mode)
    await heldThenRolled(w, 'ROWY')
    mode = 'fail'
    w.pf.prefetchBars(['ROWY'], '5', { urgent: true })
    await w.server.drain()
    expect(syms(w.server.calls, '5')).toEqual(['ROWY', 'ROWY'])          // (precondition) the tail ahead asked; it failed
    regular = true                                                       // the regular-hours re-ask may run now
    mode = 'ok'
    vi.setSystemTime(NOW + (4 * 60 + 12) * 1000)                         // 10:06:32: the next press, the same 5m bucket
    w.pf.prefetchBars(['ROWY'], '5', { urgent: true })
    await w.server.drain()
    expect(syms(w.server.calls, '5'), 'a next row was asked twice in one bucket').toEqual(['ROWY', 'ROWY'])
  })
})
