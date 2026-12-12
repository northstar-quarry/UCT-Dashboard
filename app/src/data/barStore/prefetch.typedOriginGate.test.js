// (2026-12-11, typed-switch requests on live production: ~10 /api/bars a typed switch for prefixes typed through)
// THE TYPED WARM'S ORIGIN ASKS WAIT FOR ITS TEXT'S GATE (`originGate`, SymbolSearch makeOriginGate: the text held, or Enter
// on it). Through the real store and facade (as prefetch.typedCompanions.test.js):
//   G1 gated: no origin request (the linked chart's bars), no companion told, until the gate opens; then both
//   G2 a gate cancelled (the text moved on): nothing asked, ever, and the warm says 'held'
//   G3 CONTROL: no gate: asked at once, as before
//   G4 an intraday warm waiting on ANOTHER text's gate (typed through and back) is replaced by this text's
//   G6 (2026-12-12) the typed key's lake frame is joined BEFORE the gate opens (an edge read), never after it only
//   G5 (review of #4848, L1) the companions a superseded slot deferred are never told when its gate opens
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
  const srv = installFakeBarsServer({})
  const legacy = await import('../../utils/prefetchBars')
  const { createBarStore } = await import('./index')
  const { createPrefetch } = await import('./prefetch')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  const mem = await import('../../utils/barsMemCache')
  const told = []
  legacy.registerSymbolWarmer((syms, tf) => told.push([syms.join(), String(tf)]))
  return { pf, mem, told, srv, store }
}
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
const HELD = [
  { t: '2026-11-06', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 },
  { t: '2026-11-09', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 },
  { t: '2026-11-10', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 },
]
function gate() {
  let settle
  const promise = new Promise((r) => { settle = r })
  return { promise, open: () => settle(true), cancel: () => settle(false) }
}
const barsOf = (w, sym, tf) => w.srv.calls.filter((c) => !c.q.history && c.q.sym === sym && String(c.q.tf) === tf)

describe('the typed warm asks the origin once its text held', () => {
  it('G1 gated: nothing from the origin until the gate opens, then the linked bars and the companions', async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    const g = gate()
    w.pf.warmTypedSymbol('aa', 'D', { alsoTfs: ['D', '30'], originGate: g.promise })
    await tick(500)
    expect(barsOf(w, 'AA', '30'), 'the linked chart\'s bars before the text held').toEqual([])
    expect(w.told, 'companions before the text held').toEqual([])
    g.open()
    await tick(50)
    expect(barsOf(w, 'AA', '30').length, 'the linked chart\'s bars once it held').toBe(1)
    expect(w.told).toEqual([['AA', 'D'], ['AA', '30']])
  })

  it('G2 a cancelled gate: nothing asked, ever; the warm says held', async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    const g = gate()
    const r = w.pf.warmTypedSymbol('aa', '30', { alsoTfs: ['30', 'D'], originGate: g.promise })
    await tick(300)
    g.cancel()
    await tick(2000)
    expect(barsOf(w, 'AA', '30')).toEqual([])
    expect(w.told).toEqual([])
    expect(await r).toBe('held')
  })

  it('G3 CONTROL: no gate, asked at once', async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    w.pf.warmTypedSymbol('aa', 'D', { alsoTfs: ['D', '30'] })
    await tick(50)
    expect(barsOf(w, 'AA', '30').length).toBe(1)
    expect(w.told).toEqual([['AA', 'D'], ['AA', '30']])
  })

  it('G4 a warm waiting on another text\'s gate is replaced by this text\'s, which asks once it opens', async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    const g1 = gate()
    const r1 = w.pf.warmTypedSymbol('aa', '30', { originGate: g1.promise })
    await tick(100)
    const g2 = gate()
    const r2 = w.pf.warmTypedSymbol('aa', '30', { originGate: g2.promise })
    expect(r2, 'NON-VACUITY: a second warm started, not joined to the first').not.toBe(null)
    g1.cancel()
    await tick(100)
    expect(barsOf(w, 'AA', '30')).toEqual([])
    g2.open()
    await tick(50)
    expect(barsOf(w, 'AA', '30').length).toBe(1)
    expect(await r1).toBe('superseded')
    void r2
  })

  it("G5 a superseded slot's deferred companions are never told: only the slot that replaced it tells", async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    const g1 = gate()
    w.pf.warmTypedSymbol('aa', '30', { originGate: g1.promise })   // CRW's gate: companions deferred
    await tick(100)
    const g2 = gate()
    w.pf.warmTypedSymbol('aa', '30', { originGate: g2.promise })   // the arrow's own gate replaces the slot
    await tick(50)
    g1.open()                                                        // the old text held anyway
    await tick(50)
    expect(w.told, "the superseded slot's companions").toEqual([])
    g2.open()
    await tick(50)
    expect(w.told.filter((t) => t[0] === 'AA' && t[1] === '30'), 'told once, by the live slot').toHaveLength(1)
  })

  it('G6 the lake frame of the typed key joins before the gate opens: the edge read never waits for the text to hold', async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    const seeded = []
    w.store.lakeCarries = () => true
    w.store.lakePending = () => true
    const sigs = []
    w.store.lakeSeed = (key, opts) => { seeded.push(key); sigs.push(opts && opts.signal); return Promise.resolve(true) }
    const g = gate()
    w.pf.warmTypedSymbol('aa', '30', { originGate: g.promise })
    await tick(200)
    expect(barsOf(w, 'AA', '30'), 'NON-VACUITY: the gate still holds the origin').toEqual([])
    const i = seeded.findIndex((k) => /^AA_30/.test(k))
    expect(i, 'the lake frame joined before the gate opened').toBeGreaterThanOrEqual(0)
    // (review of #4891) under the typed warm's own signal: the gate cancelled (the text moved on) aborts it
    const sig = sigs[i]
    expect(sig && typeof sig.aborted === 'boolean', 'the seed carries a signal').toBe(true)
    expect(sig.aborted).toBe(false)
    g.cancel()
    await tick(50)
    expect(sig.aborted, 'the cancelled gate aborts the join').toBe(true)
  })

  it("G7 a newer text aborts the typed key's early lake join", async () => {
    const w = await boot()
    w.mem.memPut('AA', 'D', HELD)
    w.mem.memPut('BB', 'D', HELD)
    const sigs = {}
    w.store.lakeCarries = () => true
    w.store.lakePending = () => true
    w.store.lakeSeed = (key, opts) => { if (!sigs[key]) sigs[key] = opts && opts.signal; return Promise.resolve(true) }
    w.pf.warmTypedSymbol('aa', '30', { originGate: gate().promise })
    await tick(200)
    const k = Object.keys(sigs).find((x) => /^AA_30/.test(x))
    expect(k, 'NON-VACUITY: AA joined').toBeTruthy()
    w.pf.warmTypedSymbol('bb', '30', { originGate: gate().promise })   // the next text
    await tick(50)
    expect(sigs[k].aborted, "the newer text aborted AA's join").toBe(true)
  })
})
