// ⭐⭐ (lane C, review of #2996 F1) THE CHART'S TIMEFRAME DWELL NEVER ASKS THE ORIGIN. prefetchAllTimeframes(sym, {edge})
// reads each timeframe's key from the device and the edge (D/W/M: the edge's deep history; intraday: the lake's pieces)
// and sends no /api/bars (an origin `&warm=1` per timeframe per 300 ms rest was ~3,500/s at 500 scanning members); a
// signal aborted when the member leaves the symbol asks nothing more.
//   E1 edge: every timeframe of the bar warmed, no /api/bars
//   E2 aborted before the warm runs: nothing asked at all
//   E4 the edge dwell tells no companion warmer (no indicator-column batch); the list's dwell does
//   E3 CONTROL: without `edge` (the list's dwell, unchanged) the origin warms go out, so E1 can fail
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')
  localStorage.removeItem('uct.barsHistory.enabled')
  localStorage.setItem('uct.barsHistory.bucket', '5')
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.removeItem('barspack.version'); localStorage.removeItem('uct.barsHistory.bucket'); localStorage.removeItem('uct.tickerUniverse')
})

import { OWN_URGENT_MAX } from './prefetch'

async function boot() {
  vi.resetModules()
  const server = installFakeBarsServer()
  const tu = await import('../../lib/tickerUniverse')
  tu.__resetTickerUniverseForTests()
  await tu.ensureTickerUniverse({ fetchImpl: async () => ({ ok: true, json: async () => ({ v: 't1', symbols: ['AAA', 'NVDA'] }) }) })
  const { createBarStore } = await import('./index')
  const { createPrefetch } = await import('./prefetch')
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  store.lakeHas = () => Promise.resolve(false)
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { server, store, pf }
}
const settle = async (w) => { for (let i = 0; i < 4; i++) { await w.server.flush(60); await vi.advanceTimersByTimeAsync(1); await w.server.flush(60) } }
const origin = (w) => w.server.calls.filter((c) => !c.q.history)
const TFS = ['D', 'W', 'M', '5', '15', '60']

describe('the chart\'s timeframe dwell: device and edge only', () => {
  it('E1 edge: no /api/bars for any timeframe', async () => {
    const w = await boot()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS, edge: true, signal: new AbortController().signal })
    await settle(w)
    await w.server.drain()
    expect(origin(w).map((c) => `${c.q.sym} ${c.q.tf}`)).toEqual([])
    expect(w.server.calls.some((c) => c.q.history && c.q.tf === 'D'), 'the D key asked the edge its history').toBe(true)
  })

  it('E2 the member left before the warm ran: nothing asked', async () => {
    const w = await boot()
    const ctl = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS, edge: true, signal: ctl.signal })
    ctl.abort()
    await settle(w)
    await w.server.drain()
    expect(w.server.calls).toEqual([])
  })

  it('E4 (F1b) the edge dwell tells no companion warmer (server indicator columns: an origin batch per timeframe); the list dwell does', async () => {
    const w = await boot()
    const { registerSymbolWarmer } = await import('./prefetch')
    const told = []
    const off = registerSymbolWarmer((syms, tf) => { told.push(tf) })
    try {
      w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS, edge: true, signal: new AbortController().signal })
      await settle(w)
      expect(told, 'the dwell asked the server-column warmers').toEqual([])
      w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS })
      expect(told.length, 'CONTROL: the list dwell tells them').toBeGreaterThan(0)
    } finally { if (typeof off === 'function') off() }
  })

  it('E3 CONTROL: without edge (the list\'s dwell) the origin warms go out', async () => {
    const w = await boot()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS })
    await settle(w)
    await vi.advanceTimersByTimeAsync(5000)
    await settle(w)
    await w.server.drain()
    expect(origin(w).length).toBeGreaterThan(0)
  })
  // ⭐ (2026-12-01) edge: 'tail' (ChartWidget's idle tail warm of the shown symbol's intraday timeframes): each timeframe's
  // TAIL page in the chart's own URL (the edge's tail cache shares it), nothing deeper
  it('E5 (red first) edge tail: each intraday timeframe asks its tail page, and only that', async () => {
    const w = await boot()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['5', '15', '1'], edge: 'tail', signal: new AbortController().signal })
    await settle(w)
    await w.server.drain()
    const asked = w.server.calls.filter((c) => !c.q.history).map((c) => c.q.tf).sort()
    expect(asked, 'the tail pages').toEqual(['1', '15', '5'])
    expect(w.server.calls.filter((c) => c.q.history).length, 'a tail warm asked deep history').toBe(0)
  })

  // ⛔⛔ (2026-12-02, cloud rig 46899862966: the first W -> 1M press held 0.9 - 3.6 s, 8 of 8 passes) the symbol on screen's
  // D / W / M are its own: asked at `urgent` on the SYMBOL's signal, so they leave ahead of a list's neighbour rows
  // (`grid`) and the timeframe press that needs one does not abort it
  const primes = (spy) => spy.mock.calls.map(([key, o]) => ({ key, priority: o?.priority, signal: o?.signal }))
  it("E6 (red first) ownSignal: the D key is primed at `urgent` on the symbol's signal, not the dwell's", async () => {
    const w = await boot()
    const spy = vi.spyOn(w.store, 'deepPrime')
    const dwell = new AbortController()
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS, edge: true, signal: dwell.signal, ownSignal: symbol.signal })
    await settle(w)
    const got = primes(spy)
    expect(got.length, 'NON-VACUITY: a deep history was primed').toBeGreaterThan(0)
    for (const p of got) {
      expect(p.priority, p.key).toBe('urgent')
      expect(p.signal, `${p.key}: on the dwell's signal, which the next timeframe press aborts`).toBe(symbol.signal)
    }
    await w.server.drain()
    expect(origin(w).map((c) => `${c.q.sym} ${c.q.tf}`), 'still no /api/bars').toEqual([])
  })

  it('E7 (red first) the timeframe press aborts the dwell: the own D history still goes out', async () => {
    const w = await boot()
    const dwell = new AbortController()
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['D'], edge: true, signal: dwell.signal, ownSignal: symbol.signal })
    dwell.abort()   // the member pressed a timeframe
    await settle(w)
    await w.server.drain()
    expect(w.server.calls.filter((c) => c.q.history && c.q.tf === 'D').length).toBe(1)
  })

  it('E8 CONTROL: leaving the SYMBOL before the warm ran asks nothing', async () => {
    const w = await boot()
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['D'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    symbol.abort()
    await settle(w)
    await w.server.drain()
    expect(w.server.calls).toEqual([])
  })

  it("E9 CONTROL: no ownSignal (a list, the typed pool): `grid` on the caller's signal, as before", async () => {
    const w = await boot()
    const spy = vi.spyOn(w.store, 'deepPrime')
    const dwell = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: TFS, edge: true, signal: dwell.signal })
    await settle(w)
    const got = primes(spy)
    expect(got.length).toBeGreaterThan(0)
    for (const p of got) { expect(p.priority).toBe('grid'); expect(p.signal).toBe(dwell.signal) }
  })

  // ---- review of #3709 ----
  it('E11 (red first) a board of many symbols dwelling at once: OWN_URGENT_MAX histories at `urgent`, the rest at `grid` on their own signals', async () => {
    const w = await boot()
    const out = []
    vi.spyOn(w.store, 'deepPrime').mockImplementation((key, o) => new Promise((resolve) => { out.push({ key, priority: o?.priority, signal: o?.signal, resolve }) }))
    const symbol = new AbortController()
    for (const s of ['AAA', 'BBB', 'CCC']) w.pf.prefetchAllTimeframes(s, { tfs: ['D', 'W', 'M'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(out.length, 'NON-VACUITY: nine own histories asked').toBe(9)
    expect(out.filter((p) => p.priority === 'urgent').length).toBe(OWN_URGENT_MAX)
    expect(out.slice(0, 3).map((p) => p.priority), 'the first symbol asked is the one at urgent').toEqual(['urgent', 'urgent', 'urgent'])
    for (const p of out) { expect(['urgent', 'grid']).toContain(p.priority); expect(p.signal).toBe(symbol.signal) }
    // an answer frees its place for the next one asked
    out[0].resolve(true)
    await settle(w)
    w.pf.prefetchAllTimeframes('DDD', { tfs: ['D', 'W'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(out.slice(9).map((p) => p.priority)).toEqual(['urgent', 'grid'])
  })

  it('E12 (red first) a list row is a warm (`skipFetched`); an own history always asks', async () => {
    const w = await boot()
    const spy = vi.spyOn(w.store, 'deepPrime')
    w.pf.prefetchBarsToIDB(['ROWA'], 'D', { priority: true, edge: true })
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['D'], edge: true, signal: new AbortController().signal, ownSignal: new AbortController().signal })
    await settle(w)
    const by = Object.fromEntries(spy.mock.calls.map(([key, o]) => [key.split('_')[0], o]))
    expect(Object.keys(by).sort(), 'NON-VACUITY').toEqual(['NVDA', 'ROWA'])
    expect(by.ROWA.skipFetched).toBe(true)
    expect(by.NVDA.skipFetched).toBeUndefined()
  })

  it('E13 CONTROL: the monthly of a symbol never seen (no bars held) IS asked: the calendar dates its history', async () => {
    const w = await boot()
    w.pf.prefetchAllTimeframes('NEWSYM', { tfs: ['M'], edge: true, signal: new AbortController().signal, ownSignal: new AbortController().signal })
    await settle(w)
    await w.server.drain()
    expect(w.server.calls.filter((c) => c.q.history && c.q.tf === 'M' && c.q.sym === 'NEWSYM').length).toBe(1)
  })

  it("E10 CONTROL: an intraday key of an own warm stays on the dwell's signal (its lake prime is not a deep history)", async () => {
    const w = await boot()
    const lake = []
    w.store.primeLake = (k) => { lake.push(k) }
    const dwell = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['5'], edge: true, signal: dwell.signal, ownSignal: new AbortController().signal })
    dwell.abort()
    await settle(w)
    expect(lake, 'the aborted dwell still primed an intraday lake').toEqual([])
  })
})
