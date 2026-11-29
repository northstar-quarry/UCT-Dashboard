// ⭐⭐ (2026-11-29, the typed Enter on a daily chart linked to intraday charts: 300-850 ms, profiled) THE LINKED KEYS' LAKE
// DEPTH IS JOINED WHILE THE MEMBER TYPES, held keys included. A held, current linked key was skipped by the typed warm's
// linked fetch, so its lake depth loaded only after Enter (pieces asked +70-120 ms, decoded, joined) and the switch's
// one-paint hold waited on it.
//   L1 typed on a DAILY chart: a linked 30m key already HELD (answered, current) with its depth due is joined before
//      Enter: lakePending false, the rows deeper, and no bar request for it
//   L2 a key not held: asked, then joined (as before)
//   L3 the next text aborts a load still running for the previous text's linked key (its signal), and that key stays due
//   L4 at most LINKED_LAKE_MAX linked lake loads a text (the byte budget)
//   L5 a load joined by another caller (already running) never carries the typed warm's signal into it
// Through the real store and facade, against the fake bars server and a fake lake.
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

// the lake: every intraday key's deep rows on the fake server's own grid and prices (so they join), after `ms`
function lakeOf({ ms = 0 } = {}) {
  const calls = []
  const olderBars = vi.fn((key, beforeT, opts = {}) => {
    calls.push({ key, signal: opts.signal || null })
    const step = /_30$/.test(key) ? 1800 : /_15$/.test(key) ? 900 : /_60$/.test(key) ? 3600 : 300
    const out = []
    for (let t = OPEN - step * 400; t <= OPEN + 600; t += step) if (t < beforeT) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
    return new Promise((resolve, reject) => {
      const done = () => resolve({ bars: out })
      if (!ms) return done()
      const id = setTimeout(done, ms)
      opts.signal?.addEventListener?.('abort', () => { clearTimeout(id); reject(new Error('aborted')) }, { once: true })
    })
  })
  return { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true), calls }
}

async function boot({ lake }) {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const { createPrefetch, LINKED_LAKE_MAX } = await import('./prefetch')
  const { keyOf } = await import('./types')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: lake,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { server, store, pf, LINKED_LAKE_MAX, k: (sym, tf) => keyOf({ sym, tf }) }
}
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
// hold `keys` answered and current, with their lake depth still due (as a list's warm leaves them)
async function holdAnswered(w, keys) {
  for (const key of keys) w.store.ensure(key, { priority: 'grid', warm: true })
  await w.server.drain()
  await tick(20)
}
const barAsks = (w, sym, tf) => w.server.calls.filter((c) => !c.q.history && c.q.sym === sym && String(c.q.tf) === String(tf)).length

describe('a typed ticker\'s linked intraday keys get their lake depth before Enter', () => {
  it('L1 typed on a DAILY chart: a linked 30m key already held and current is joined (no bar request, depth not due)', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const kD = w.k('REAL', 'D'), k30 = w.k('REAL', '30')
    await holdAnswered(w, [kD, k30])
    expect(w.store.lakePending(k30)).toBe(true)
    const first = w.store.peek(k30).bars[0].t
    const asked30 = barAsks(w, 'REAL', '30')
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['D', '30'] })
    await tick(50)
    expect(w.store.lakePending(k30)).toBe(false)                    // the press finds the depth held: no lake hold
    expect(w.store.peek(k30).bars[0].t).toBeLessThan(first)
    expect(barAsks(w, 'REAL', '30')).toBe(asked30)                  // and asked nothing of the origin for it
  })

  it('L2 a linked key not held: asked, then joined', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const kD = w.k('REAL', 'D'), k30 = w.k('REAL', '30')
    await holdAnswered(w, [kD])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(50)
    await w.server.drain()
    await tick(50)
    expect(barAsks(w, 'REAL', '30')).toBeGreaterThan(0)
    expect(w.store.lakePending(k30)).toBe(false)
  })

  it('L3 the next text aborts the previous text\'s linked lake load; that key stays due', async () => {
    const lake = lakeOf({ ms: 500 })
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30, w.k('OTHR', 'D')])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(20)
    const mine = lake.calls.find((c) => c.key === k30)
    expect(mine).toBeTruthy()
    expect(mine.signal.aborted).toBe(false)
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // the member typed on
    await tick(20)
    expect(mine.signal.aborted).toBe(true)
    await tick(600)
    expect(w.store.lakePending(k30)).toBe(true)                     // an aborted load settles nothing
  })

  it('L4 at most LINKED_LAKE_MAX linked lake loads a text', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const tfs = ['1', '5', '15', '30']
    await holdAnswered(w, [w.k('REAL', 'D'), ...tfs.map((t) => w.k('REAL', t))])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: tfs })
    await tick(50)
    const linked = new Set(lake.calls.map((c) => c.key))
    expect(linked.size).toBe(w.LINKED_LAKE_MAX)
  })

  it('L5 a load already running for the key (another caller\'s) never carries the typed warm\'s signal', async () => {
    const lake = lakeOf({ ms: 500 })
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30])
    const theirs = w.store.lakeSeed(k30)                             // e.g. the chart's own subscribe
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(20)
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // aborts the typed warm's signal
    await tick(600)
    await expect(theirs).resolves.toBe('join')                      // the running load finished regardless
    expect(lake.calls.filter((c) => c.key === k30).length).toBe(1)
    expect(w.store.lakePending(k30)).toBe(false)
  })
})
