// ⭐ (2026-12-09, members' field data: `daily-hold` 2 of 24 within 60 ms) THE D/W/M PREPARE, AHEAD OF ENTER
// (prefetch prepareTypedDaily, called by ChartPane's typed intent for a D/W/M chart). A typed name met the daily hold at
// Enter (useSymbolHandoff dailyHoldWhy (b): the deep history due, no answered rows covering the view): the typed warm
// alone cuts its tail to EDGE_TAIL_BARS while nothing holds the key, and the cover page left only with Enter's prepare.
// Through the real store, network and prefetch, a fake /api/bars whose deep history is slow (a cold edge):
//   A1 the prepare ahead, while the member types: the cover page goes out BEFORE Enter, and the rows that cover the
//      view are answered rows (the hold's (b) no longer holds); CONTROL: the typed warm alone asks no cover before Enter
//   A2 ONE PER SYMBOL, NOT PER KEYSTROKE: the same name asked again is the same prepare (no second run)
//   A3 LATEST-ONLY: a new name aborts the older name's prepare, and its requests
//   A4 text no authority calls a ticker asks nothing
//   A5 it is not Enter: the typed warm of the same key is still aborted by the next text (never `kept`)
//   A6 (review of #4402) it runs at the typed warm's rank, never `visible` (a shown chart's and Enter's): CONTROL Enter's does
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const known = vi.hoisted(() => ({ fn: (s) => s !== 'ZZZQ' }))
vi.mock('../../lib/tickerUniverse', async (orig) => ({ ...(await orig()), isKnownTicker: (s) => known.fn(s) }))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime((OPEN + 1800) * 1000)
  localStorage.setItem('barspack.version', 'test')
  localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version'); localStorage.removeItem('uct.barsHistory.bucket') })

async function boot() {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const { createPrefetch } = await import('./prefetch')
  const net = await import('./network')
  const { dateCoverMaxFor } = await import('../../utils/barsBackfill')
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  return { server, store, pf: createPrefetch({ store, tickerMeta: () => {} }), net, cover: dateCoverMaxFor('D') }
}
// answer every request but the deep history (a cold edge: still building it), advancing the clock by `ms`
async function runFor(w, ms) {
  for (let t = 0; t < ms; t += 50) {
    for (const c of w.server.open()) if (!c.q.history) c.respond()
    await vi.advanceTimersByTimeAsync(50)
  }
}
const tails = (w, sym) => w.server.calls.filter((c) => c.q.sym === sym && c.q.tf === 'D' && !c.q.history).map((c) => c.q.bars)
const COVER = 1400

describe('the D/W/M prepare, ahead of Enter', () => {
  it('A1 the cover page goes out while the member types, and answered rows cover the view before Enter', async () => {
    const w = await boot()
    const { EDGE_FALLBACK_MS } = w.net
    w.pf.warmTypedSymbol('EVMN', 'D', { cover: COVER })
    w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    await runFor(w, EDGE_FALLBACK_MS + 200)                  // still typing: no Enter
    expect(tails(w, 'EVMN'), `the cover page went out before Enter (tails: ${JSON.stringify(tails(w, 'EVMN'))})`).toContain(w.cover)
    // ...and ANSWERED before Enter (the fake answers a few synthetic rows: the cover page's answer is what Enter's hold reads)
    const coverCall = w.server.calls.find((c) => c.q.sym === 'EVMN' && c.q.tf === 'D' && !c.q.history && c.q.bars === w.cover)
    expect(coverCall.done && !coverCall.aborted, 'the cover page answered').toBe(true)
    expect(w.store.peek(w.pf.keyFor('EVMN', 'D'))?.restSeen, 'answered rows held').toBe(true)
  }, 20_000)

  it('A1 control: the typed warm alone asks no cover before Enter', async () => {
    const w = await boot()
    const { EDGE_FALLBACK_MS } = w.net
    w.pf.warmTypedSymbol('EVMN', 'D', { cover: COVER })
    await runFor(w, EDGE_FALLBACK_MS + 200)
    expect(tails(w, 'EVMN').length, 'NON-VACUITY: the warm asked its tail').toBeGreaterThan(0)
    expect(tails(w, 'EVMN')).not.toContain(w.cover)
  }, 20_000)

  it('A2 the same name asked on every keystroke is ONE prepare', async () => {
    const w = await boot()
    const p1 = w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    await runFor(w, 100)
    const p2 = w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    const p3 = w.pf.prepareTypedDaily('evmn', 'D', { cover: COVER })
    expect(p1).toBeTruthy()
    expect(p2).toBe(p1)
    expect(p3).toBe(p1)
    // another timeframe is another slot, not a repeat
    const pw = w.pf.prepareTypedDaily('EVMN', 'W', { cover: 300 })
    expect(pw).not.toBe(p1)
    expect(w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER }), 'the other slot leaves this one standing').toBe(p1)
  }, 20_000)

  it('A3 a new name aborts the older name\'s prepare and its requests', async () => {
    const w = await boot()
    const first = w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    let out
    first.then((v) => { out = v })
    await vi.advanceTimersByTimeAsync(20)                    // its requests are out, unanswered
    const open = w.server.calls.filter((c) => c.q.sym === 'EVMN' && !c.done)
    expect(open.length, 'NON-VACUITY: EVMN requests in flight').toBeGreaterThan(0)
    w.pf.prepareTypedDaily('CRBG', 'D', { cover: COVER })
    await runFor(w, 200)
    expect(out, 'the older prepare ended').toBe('error')
    expect(w.server.calls.filter((c) => c.q.sym === 'EVMN').some((c) => c.aborted), 'and its requests were aborted').toBe(true)
    expect(tails(w, 'CRBG').length, 'the newer name is asked').toBeGreaterThan(0)
  }, 20_000)

  it('A4 text no authority calls a ticker asks nothing', async () => {
    const w = await boot()
    const lake = vi.spyOn(w.store, 'lakeHas').mockImplementation(async () => false)
    const p = w.pf.prepareTypedDaily('ZZZQ', 'D', { cover: COVER })
    await runFor(w, 400)
    expect(await p).toBe('unknown')
    expect(w.server.calls.filter((c) => c.q.sym === 'ZZZQ')).toEqual([])
    lake.mockRestore()
  }, 20_000)

  it('A5 it is not Enter: the next text still aborts the typed warm of the same key', async () => {
    const w = await boot()
    let warmOut = 'pending'
    Promise.resolve(w.pf.warmTypedSymbol('EVMN', 'D', { cover: COVER })).then((v) => { warmOut = v })
    w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    await vi.advanceTimersByTimeAsync(20)
    w.pf.warmTypedSymbol('CRBG', 'D', { cover: COVER })        // the next text
    await runFor(w, 200)
    expect(warmOut, 'the older typed warm was aborted (false), not kept').toBe(false)
  }, 20_000)

  it("A6 the prepare ahead of Enter asks at the typed warm's rank, never visible; Enter's own prepare still does", async () => {
    const w = await boot()
    const prime = vi.spyOn(w.store, 'deepPrime')
    w.pf.prepareTypedDaily('EVMN', 'D', { cover: COVER })
    await runFor(w, 300)
    const ranks = prime.mock.calls.map((a) => a[1]?.priority)
    expect(ranks.length, 'NON-VACUITY: the deep history was asked').toBeGreaterThan(0)
    expect(ranks.every((r) => r === 'urgent'), ranks.join(',')).toBe(true)
    prime.mockClear()
    const ac = new AbortController()
    w.pf.prepareDailyForDisplay('CRBG', 'D', { cover: COVER, signal: ac.signal }).catch(() => {})   // Enter
    await runFor(w, 300)
    ac.abort()
    expect(prime.mock.calls.map((a) => a[1]?.priority), 'CONTROL: Enter asks at visible').toContain('visible')
  }, 20_000)
})
