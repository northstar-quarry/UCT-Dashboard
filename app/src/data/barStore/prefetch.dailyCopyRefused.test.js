// prefetch.dailyCopyRefused: would the chart refuse to paint the daily copy held for a symbol (2026-12-09)? The chart's own
// verdict (marketSession.dailyCachePaintVerdict: useBarSnapshotBars `_dailyLocalRefused`) on the same tail, saved time,
// clock and seed. And the switch's daily prepare asks the server for such a copy instead of reporting on it.
//   P1 Wednesday 22:00 ET, a copy ending Tuesday: refused; one ending Wednesday: painted
//   P2 the chart could state today itself (its seed): not refused, as the chart paints it
//   P3 an answered key, nothing held, W / M, a breadth series: never
//   P4 the prepare: a refused copy does not satisfy it (the server is asked); one that paints does (nothing asked)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, installSymbolIds } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer } from './testing/fakeBarsServer'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const day = (d) => Date.UTC(2026, 11, d) / 1000
const NOW = Date.UTC(2026, 11, 10, 3, 0)                          // Wed 2026-12-09, 22:00 ET
/** Daily rows, weekdays only, ending on December `d`. */
const rows = (d, n = 900) => {
  const out = []
  for (let t = day(d); out.length < n; t -= 86400) { const w = new Date(t * 1000).getUTCDay(); if (w !== 0 && w !== 6) out.unshift({ t, o: 50, h: 51, l: 49, c: 50.5, v: 1000 }) }
  return out
}
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.setItem('barspack.version', 't') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

const seedable = { on: false }
function boot() {
  seedable.on = false
  const server = installFakeBarsServer()
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null, device: null })
  const pf = createPrefetch({ store, tickerMeta: () => {}, now: () => Date.now(), seedable: () => seedable.on })
  /** The copy this browser saved, as the hydrate leaves it: local rows, no server answer. */
  const saved = (sym, list, savedAt) => {
    const key = keyOf({ sym, tf: 'D' })
    store.registry.getSnapshot(key)
    store.registry.acquire(key)
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, gen: store.registry.getSnapshot(key).gen, payload: { sym, bars: list, saved_at: savedAt } })
    vi.spyOn(store.persist, 'savedAtOf').mockReturnValue(savedAt)
    return key
  }
  return { server, store, pf, saved }
}

describe('dailyCopyRefused', () => {
  it('P1 a copy missing the newest session is refused; one that holds it is not', () => {
    const w = boot()
    w.saved('EFSC', rows(8), Date.UTC(2026, 11, 9, 2))
    expect(w.store.peek(keyOf({ sym: 'EFSC', tf: 'D' }))?.bars?.length, 'NON-VACUITY: the copy is held').toBe(900)
    expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(true)
    const v = boot()
    v.saved('EFSC', rows(9), NOW - 60_000)
    expect(v.pf.dailyCopyRefused('EFSC', 'D')).toBe(false)
  })

  it('P2 a symbol whose today the chart can state itself is not refused; a copy two sessions behind is', () => {
    const w = boot()
    w.saved('EFSC', rows(8), Date.UTC(2026, 11, 9, 2))
    seedable.on = true
    expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(false)
    const v = boot()
    v.saved('EFSC', rows(4), Date.UTC(2026, 11, 5, 2))
    seedable.on = true
    expect(v.pf.dailyCopyRefused('EFSC', 'D')).toBe(true)
  })

  it('P3 W / M, a key nothing holds, an answered one and a breadth series are never refused', () => {
    const w = boot()
    const key = w.saved('EFSC', rows(8), Date.UTC(2026, 11, 9, 2))
    expect(w.pf.dailyCopyRefused('EFSC', 'W')).toBe(false)
    expect(w.pf.dailyCopyRefused('NONE', 'D')).toBe(false)
    installSymbolIds({ isBreadth: (s) => s === 'EFSC' })
    try { expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(false) } finally { installSymbolIds({}) }
    expect(w.pf.dailyCopyRefused('EFSC', 'D'), 'CONTROL').toBe(true)
    w.store.registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: w.store.registry.getSnapshot(key).gen, payload: { sym: 'EFSC', tf: 'D', bars: rows(8) } })
    if (w.store.peek(key).restSeen) expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(false)
  })
})

describe('P4 the switch\'s daily prepare', () => {
  const prepare = async (end) => {
    const w = boot()
    w.saved('EFSC', rows(end), end === 9 ? NOW - 60_000 : Date.UTC(2026, 11, 9, 2))
    vi.spyOn(w.store, 'deepPending').mockReturnValue(false)        // its deep history joined on an earlier visit
    let out
    w.pf.prepareDailyForDisplay('EFSC', 'D', {}).then((v) => { out = v })
    await vi.advanceTimersByTimeAsync(300)
    return { w, out: () => out }
  }
  it('a refused copy: the server is asked, and nothing is reported before it answers', async () => {
    const { w, out } = await prepare(8)
    expect(w.server.calls.filter((c) => c.q.sym === 'EFSC' && c.q.tf === 'D' && !c.q.history).length).toBeGreaterThan(0)
    expect(out()).toBeUndefined()
  })
  it('CONTROL: a copy the chart paints is reported, and nothing is asked', async () => {
    const { w, out } = await prepare(9)
    expect(out()).toBe('current')
    expect(w.server.calls.filter((c) => c.q.sym === 'EFSC')).toEqual([])
  })
})
