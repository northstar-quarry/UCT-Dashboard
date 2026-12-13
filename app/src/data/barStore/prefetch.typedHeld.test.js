// ⭐ (2026-12-13, 8 linked charts, typed Enter: every pane refused 'shadow-other-row') THE TYPED TEXT'S KEY STAYS HELD ONCE ITS
// WARM ANSWERED 'cache'. On a board whose shown and hidden charts already hold more bars than the registry's budget, the
// warm's own read pin was the only thing holding the key it had just hydrated: its release evicted it at once, so the
// chart's `covers()` (ChartPane handleTypedIntent, heldRows) found 0 rows, the typed name was never published, and the
// hidden layers were never aimed at it (instrumented production build, 8-linked board: `warm` 'cache' then
// `covers` need 600 held 0 on every key of ABBV / BAC / H, the shadows still on the previous front's row at Enter).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

// a store whose registry is ALREADY over its bar budget with the board's own (subscribed) keys
async function boot({ budget = 1500 } = {}) {
  vi.resetModules()
  const server = installFakeBarsServer({})
  const { createBarStore } = await import('./index')
  const { createRegistry } = await import('./registry')
  const { createPrefetch } = await import('./prefetch')
  const { keyOf } = await import('./types')
  const idb = await import('../../utils/barsIDB')
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), barBudget: budget })
  const store = createBarStore({
    registry, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  const k = (sym, tf) => keyOf({ sym, tf })
  const known = (sym) => idb.idbPutMonotonic(sym, 'D', [{ t: '2026-11-09', o: 1, h: 1, l: 1, c: 1, v: 1 }])
  const rows = () => intradayRows(5, Math.floor(NOW / 1000) - 300, { from: OPEN - 14 * 86400 })
  // the board: a chart on screen holds more than the whole budget
  await known('BRD')
  await idb.idbPutMonotonic('BRD', '5', rows())
  const off = registry.subscribe(k('BRD', '5'), () => {})
  await store.persist.hydrate(k('BRD', '5'))
  return { server, store, registry, pf, k, idb, known, rows, off }
}

describe('the typed text\'s key, held', () => {
  it('H1 a typed key answered from the local copy is still held when the warm resolves, on a board over its budget', async () => {
    const w = await boot()
    const { COVER_ROWS } = await import('./coverRows')
    expect(w.store.peek(w.k('BRD', '5')).depth).toBeGreaterThan(1500)          // the board alone is over the budget
    await w.known('LOC')
    await w.idb.idbPutMonotonic('LOC', '5', w.rows())
    const typed = w.pf.warmTypedSymbol('LOC', '5')
    await w.server.drain()
    await expect(typed).resolves.toBe('cache')
    // what the chart asks next (ChartPane covers(): heldRows at the view's need)
    expect(w.pf.heldRows('LOC', '5', { showExtended: true })).toBeGreaterThanOrEqual(COVER_ROWS)
  })

  it('H2 the next text lets the previous key go (one typed key held at a time)', async () => {
    const w = await boot()
    await w.known('LOC'); await w.known('LOD')
    await w.idb.idbPutMonotonic('LOC', '5', w.rows())
    await w.idb.idbPutMonotonic('LOD', '5', w.rows())
    await expect(w.pf.warmTypedSymbol('LOC', '5')).resolves.toBe('cache')
    await expect(w.pf.warmTypedSymbol('LOD', '5')).resolves.toBe('cache')
    await vi.advanceTimersByTimeAsync(0)
    expect(w.registry.refs(w.k('LOC', '5'))).toBe(0)
    expect(w.store.peek(w.k('LOC', '5'))).toBe(null)                              // over budget: evicted once let go
    expect(w.registry.refs(w.k('LOD', '5'))).toBe(1)
  })

  it('H3 the hold has a backstop: a search left open does not pin the key for good', async () => {
    const w = await boot()
    const { HOLD_TYPED_KEY_MS } = await import('./prefetch')
    await w.known('LOC')
    await w.idb.idbPutMonotonic('LOC', '5', w.rows())
    await expect(w.pf.warmTypedSymbol('LOC', '5')).resolves.toBe('cache')
    expect(w.registry.refs(w.k('LOC', '5'))).toBe(1)
    await vi.advanceTimersByTimeAsync(HOLD_TYPED_KEY_MS + 10)
    expect(w.registry.refs(w.k('LOC', '5'))).toBe(0)
  })
})
