// ⭐⭐ (2026-12-16, the live-market sweep of 12-16: 58 of 97 late row clicks were the normal switch, the row's request leaving
// at the click; the hover's warm is due 120 ms after the pointer entered, the press came 60 ms after it and the click 70 ms
// later) A ROW PRESSED RUNS ITS WARM NOW (prefetch.prefetchBarOnIntent, `delay` 0: Watchlists onRowPress), taking over the
// hover's wait. Through the real store and facade (as prefetch.tailAhead.test.js):
//   I1 a press 60 ms after the pointer entered: the row's request leaves at the press, not at the hover's 120 ms
//   I2 ...and never twice: the hover's timer is taken over (one request, after the hover's time too)
//   I3 CONTROL a second hover while one waits changes nothing: one request, at the first hover's debounce
//   I4 CONTROL a press with no hover waiting asks at once
// Mutation proof (remote): the take-over (`ms < pending.ms`: clear and re-arm) removed, i.e. any pending timer returns -> I1
// red; the cleared timer left running (no clearTimer) with its entry check removed -> I2 red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session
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

async function boot() {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const { createPrefetch } = await import('./prefetch')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { server, store, pf }
}
/** the /api/bars requests of timeframe `tf` (never a history or lake read), by symbol */
const syms = (calls, tf) => calls.filter((c) => c.url.startsWith('/api/bars/') && c.q.tf === tf).map((c) => c.q.sym)
const PRESS = { delay: 0 }
/** move the clock `ms`, one millisecond at a time, letting the warm's own awaits (the saved-copy read, the ask) run */
const run = async (w, ms = 1) => { for (let i = 0; i < Math.max(1, ms); i++) { await vi.advanceTimersByTimeAsync(1); await w.server.flush(40) } }

describe('a row pressed: its warm runs at the press', () => {
  it('I1 a press 60 ms after the pointer entered: the row\'s request leaves at the press, not at the hover\'s 120 ms', async () => {
    const w = await boot()
    w.pf.prefetchBarOnIntent('PRSA', '60')               // the pointer enters the row (the hover's debounce)
    await run(w, 60)
    expect(syms(w.server.calls, '60'), 'NON-VACUITY: nothing asked inside the hover\'s debounce').toEqual([])
    w.pf.prefetchBarOnIntent('PRSA', '60', PRESS)        // the press
    await run(w, 30)                                       // 90 ms after the pointer entered: the hover's warm is not due
    expect(syms(w.server.calls, '60'), 'the request leaves at the press, not 120 ms after the pointer entered').toEqual(['PRSA'])
  })

  it('I2 ...and never twice: the hover's timer is taken over (its warm runs once)', async () => {
    const w = await boot()
    // a 5m row: its page is short of the view, so each run of the warm primes the lake's frame once (counted here)
    const primed = []
    w.store.primeLake = (k) => { primed.push(k) }
    w.pf.prefetchBarOnIntent('PRSB', '5')
    await run(w, 60)
    w.pf.prefetchBarOnIntent('PRSB', '5', PRESS)
    await run(w, 30)
    expect(primed.length, 'NON-VACUITY: the press ran the warm').toBe(1)
    await run(w, 200)                                      // past the hover's own time
    await w.server.drain()
    expect(primed.length, 'the hover's warm did not run again').toBe(1)
    expect(syms(w.server.calls, '5'), 'one request for the row').toEqual(['PRSB'])
  })

  it('I3 CONTROL a second hover while one waits changes nothing: one request, at the first one\'s debounce', async () => {
    const w = await boot()
    w.pf.prefetchBarOnIntent('HVRA', '60')
    await run(w, 60)
    w.pf.prefetchBarOnIntent('HVRA', '60')
    await run(w, 30)
    expect(syms(w.server.calls, '60'), 'a hover again is no press').toEqual([])
    await run(w, 60)                                       // 150 ms: the first hover's debounce has ended
    expect(syms(w.server.calls, '60')).toEqual(['HVRA'])
    await w.server.drain()
    expect(syms(w.server.calls, '60')).toEqual(['HVRA'])
  })

  it('I4 CONTROL a press with no hover waiting asks at once', async () => {
    const w = await boot()
    w.pf.prefetchBarOnIntent('PRSC', '60', PRESS)
    await run(w, 30)
    expect(syms(w.server.calls, '60')).toEqual(['PRSC'])
  })
})
