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

  // ⚡⚡ (2026-12-02, cloud rig 46990435020: the first 1h press of a 5m -> 15m -> 30m -> 1h walk held 920 - 1,522 ms in 4 of
  // 4 runs, loading 1h's history inside the press) the symbol on screen's INTRADAY histories ride the SYMBOL's signal too
  // (`keep`): a timeframe press no longer drops the next timeframe's lake prime. Normal lane: never `urgent`, never counted
  // against OWN_URGENT_MAX; one warm per key at a time; leaving the symbol aborts them, their pieces included.
  // ⚰️ This was "E10 CONTROL: an intraday key of an own warm stays on the dwell's signal", the behaviour the rig measured.
  const lakeSpy = (w) => { const lake = []; w.store.primeLake = (k, o) => { lake.push({ k, signal: o?.signal ?? null }) }; return lake }
  it("E10 (red first) a timeframe press (the dwell's signal aborted) still primes the symbol's intraday lake, on the symbol's signal", async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const dwell = new AbortController()
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60', '30'], edge: true, signal: dwell.signal, ownSignal: symbol.signal })
    dwell.abort()   // the member pressed a timeframe
    await settle(w)
    expect(lake.map((x) => x.k.split('_').slice(0, 2).join('_')).sort(), '60 and 30 still primed').toEqual(['NVDA_30', 'NVDA_60'])
    for (const x of lake) expect(x.signal, `${x.k}: on the symbol's signal`).toBe(symbol.signal)
  })

  it('E14 (red first) leaving the SYMBOL before the warm ran primes nothing; after, its prime carries the signal that stops its pieces', async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60', '30'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    symbol.abort()
    await settle(w)
    expect(lake, 'the old symbol still primed').toEqual([])
    // control on the same boot: a symbol not left primes
    const next = new AbortController()
    w.pf.prefetchAllTimeframes('AAA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: next.signal })
    await settle(w)
    expect(lake.map((x) => x.k.split('_')[0]), 'NON-VACUITY').toEqual(['AAA'])
    expect(lake[0].signal).toBe(next.signal)
  })

  it('E15 (red first) presses while the warm is out ask nothing new: one prime per key, whatever the number of dwells', async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const symbol = new AbortController()
    for (let press = 0; press < 4; press++) {
      const dwell = new AbortController()
      w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60', '30', '15'], edge: true, signal: dwell.signal, ownSignal: symbol.signal })
      dwell.abort()
    }
    await settle(w)
    expect(lake.length, 'one prime per intraday key across four presses').toBe(3)
    // ...and once those are out, the next dwell may ask again (historyFeed `prime` keeps its own once-per-key set)
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(lake.length, 'the guard holds only while the warm is out').toBe(4)
  })

  // ⛔ (review of #3776, F1) the guard is per VISIT (the symbol's signal), not per key
  it("E18 (red first) A, then B, then A again while A's first warm is still held: the second visit primes A_60", async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const held = []
    vi.spyOn(w.store.persist, 'hydrate').mockImplementation(() => new Promise((r) => held.push(r)))   // the quiet gate holds it
    const a1 = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: a1.signal })
    await settle(w)
    expect(held.length, "NON-VACUITY: the first visit's warm is held").toBe(1)
    a1.abort()                                                   // pressed to B
    const a2 = new AbortController()                             // ...and back to A
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: a2.signal })
    await settle(w)
    for (const r of held.splice(0)) r()
    await settle(w)
    for (const r of held.splice(0)) r()
    await settle(w)
    expect(lake.map((x) => x.signal === a2.signal), 'the second visit primed A_60, on its own signal').toEqual([true])
  })

  it("E19 (red first) a warm whose device read threw is released: the same visit's next dwell asks again", async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const spy = vi.spyOn(w.store.persist, 'hydrate').mockImplementationOnce(() => { throw new Error('device read failed') })
    const symbol = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(spy, 'NON-VACUITY: the device read ran').toHaveBeenCalled()
    expect(lake, 'the throwing warm primed nothing').toEqual([])
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(lake.length, 'released: asked again').toBe(1)
  })

  it("E20 (red first) two charts on one symbol: the one leaving first does not take the other's warm with it", async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const x = new AbortController()
    const y = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: x.signal })
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: new AbortController().signal, ownSignal: y.signal })
    x.abort()                                                    // chart X leaves before the warms ran
    await settle(w)
    expect(lake.map((p) => p.signal === y.signal), 'chart Y still primed, on its own signal').toEqual([true])
  })

  it('E16 CONTROL: D / W / M unchanged; intraday keys of the same warm are never `urgent` and take no OWN_URGENT_MAX place', async () => {
    const w = await boot()
    lakeSpy(w)
    const out = []
    vi.spyOn(w.store, 'deepPrime').mockImplementation((key, o) => new Promise((resolve) => { out.push({ key, priority: o?.priority, signal: o?.signal, resolve }) }))
    const symbol = new AbortController()
    // intraday FIRST: if they took urgent places, D / W / M of the same warm would fall to `grid`
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['5', '15', '30', '60', 'D', 'W', 'M'], edge: true, signal: new AbortController().signal, ownSignal: symbol.signal })
    await settle(w)
    expect(out.map((p) => p.key.split('_')[1]).sort(), 'only the date timeframes ask a deep history').toEqual(['D', 'M', 'W'])
    for (const p of out) { expect(p.priority, p.key).toBe('urgent'); expect(p.signal).toBe(symbol.signal) }
  })

  it("E17 CONTROL: without ownSignal (a list, the typed pool) an intraday key stays on the caller's signal: a press drops it", async () => {
    const w = await boot()
    const lake = lakeSpy(w)
    const dwell = new AbortController()
    w.pf.prefetchAllTimeframes('NVDA', { tfs: ['60'], edge: true, signal: dwell.signal })
    dwell.abort()
    await settle(w)
    expect(lake).toEqual([])
  })
})
