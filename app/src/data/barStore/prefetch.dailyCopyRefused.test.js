// prefetch.dailyCopyRefused: would the chart refuse to paint the daily copy held for a symbol (2026-12-09)? The chart's own
// verdict (marketSession.dailyCachePaintVerdict: useBarSnapshotBars `_dailyLocalRefused`) on the same tail, saved time,
// clock and seed. Read by the switch (useSymbolHandoff.refusedCopy.test.jsx).
//   P1 Wednesday 22:00 ET, a copy ending Tuesday: refused; one ending Wednesday: painted
//   P2 the chart could state today itself (its seed): not refused, as the chart paints it
//   P4 the app's own seed test (`_dailySeedable`) says what the chart's seed says (`resolveDailyTodaySeed`), row by row
//   P3 an answered key, nothing held, W / M, a breadth series: never
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, installSymbolIds } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer } from './testing/fakeBarsServer'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { resolveDailyTodaySeed } from '../../components/chart/useLegacyChartBars'
import { setDeviceWmNamed } from '../deviceStore/tfs'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once): this file states the off half too.
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const page = vi.hoisted(() => ({ row: null }))
vi.mock('../../hooks/livePriceStore', async (orig) => ({ ...(await orig()), getSnapshot: () => (page.row ? { EFSC: page.row } : {}) }))

const day = (d) => Date.UTC(2026, 11, d) / 1000
const NOON_10 = Date.UTC(2026, 11, 10, 17, 0)                     // Thu 2026-12-10, 12:00 ET, the session running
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
function boot(device = null, own = false) {
  seedable.on = false
  installFakeBarsServer()
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null, device })
  const pf = createPrefetch({ store, tickerMeta: () => {}, now: () => Date.now(), ...(own ? {} : { seedable: () => seedable.on }) })
  /** The copy this browser saved, as the hydrate leaves it: local rows, no server answer. */
  const saved = (sym, list, savedAt) => {
    const key = keyOf({ sym, tf: 'D' })
    store.registry.getSnapshot(key)
    store.registry.acquire(key)
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, gen: store.registry.getSnapshot(key).gen, payload: { sym, bars: list, saved_at: savedAt } })
    vi.spyOn(store.persist, 'savedAtOf').mockReturnValue(savedAt)
    return key
  }
  return { store, pf, saved }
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

  it.each([
    ['a day of its own', { fetched_at_ms: NOON_10 }, true],
    ["the last session's row", { market_closed: true, session_close_at: Date.UTC(2026, 11, 9, 21) / 1000 }, false],
    ['a row kept from yesterday', { fetched_at_ms: Date.UTC(2026, 11, 9, 20) }, false],
    ['no row', null, false],
  ])('P4 %s: the switch and the chart answer alike', (_name, over, seeds) => {
    vi.setSystemTime(NOON_10)
    page.row = over && { price: 50.2, day_open: 50.1, day_high: 50.4, day_low: 50, prev_close: 50.5, ext_session: null, ...over }
    const w = boot(null, true)
    w.saved('EFSC', rows(9), NOON_10 - 60_000)
    const seed = resolveDailyTodaySeed({ sym: 'EFSC', resolvedTf: 'D', _developingBarISO: () => '2026-12-10', _effLivePrice: (r) => r.price, _liveSane: () => true })
    expect(!!seed).toBe(seeds)
    expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(!seeds)
    page.row = null
  })

  it('P3 W / M, a key nothing holds, an answered one and a breadth series are never refused', () => {
    const w = boot()
    const key = w.saved('EFSC', rows(8), Date.UTC(2026, 11, 9, 2))
    expect(w.pf.dailyCopyRefused('EFSC', 'W')).toBe(false)
    expect(w.pf.dailyCopyRefused('NONE', 'D')).toBe(false)
    installSymbolIds({ isBreadth: (s) => s === 'EFSC' })
    try { expect(w.pf.dailyCopyRefused('EFSC', 'D')).toBe(false) } finally { installSymbolIds({}) }
    expect(w.pf.dailyCopyRefused('EFSC', 'D'), 'CONTROL').toBe(true)
    const held = w.store.peek(key)
    vi.spyOn(w.store, 'peek').mockReturnValue({ ...held, restSeen: true })
    expect(w.pf.dailyCopyRefused('EFSC', 'D'), 'the server has answered').toBe(false)
  })

  it('P4 W / M where the device serves them: a copy saved before the last session ended; else never', () => {
    const on = (tf, savedAt, o = {}) => {
      const w = boot(o.device === null ? null : { peek: () => null, read: async () => null, packsHere: () => o.packs !== false })
      const key = keyOf({ sym: 'EFSC', tf })
      w.saved('EFSC', rows(8), savedAt)   // (its saved time is every key's)
      w.store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, gen: w.store.registry.getSnapshot(key).gen, payload: { sym: 'EFSC', bars: [{ t: day(4), o: 1, h: 1, l: 1, c: 1, v: 1 }], saved_at: savedAt } })
      if (o.error) w.store.registry.dispatch(key, { type: ACTION.REST_ERROR, key, gen: w.store.registry.getSnapshot(key).gen, payload: { error: o.error } })
      if (o.release) w.pf.releaseRefusedCopy('EFSC', tf)
      if (o.later) vi.setSystemTime(Date.now() + o.later)
      if (o.seen) vi.spyOn(w.store, 'peek').mockReturnValue({ ...w.store.peek(key), restSeen: true })
      return w.pf.dailyCopyRefused('EFSC', tf)
    }
    const before = Date.UTC(2026, 11, 9, 20, 59), after = Date.UTC(2026, 11, 10, 1)     // Wednesday 15:59 and 20:00 ET
    for (const tf of ['W', 'M']) expect(on(tf, before), `${tf} reads off`).toBe(false)
    setDeviceWmNamed(true)
    try {
      for (const tf of ['W', 'M']) {
        expect([on(tf, before), on(tf, after), on(tf, before, { seen: true })], tf).toEqual([true, false, false])
        expect(boot({ peek: () => null, read: async () => null }).pf.dailyCopyRefused('NONE', tf)).toBe(false)
      }
      vi.setSystemTime(Date.UTC(2026, 11, 10, 16, 0))                                      // Thursday 11:00 ET
      expect([on('W', after), on('W', Date.now() - 60_000)], 'in the session: two minutes').toEqual([true, false])
      // (2026-12-10) out of the session: the close, plus its five minutes to settle; never midnight UTC
      vi.setSystemTime(Date.UTC(2026, 11, 10, 22, 30))                                     // Thursday 17:30 ET
      expect([on('W', Date.UTC(2026, 11, 10, 21, 4)), on('W', Date.UTC(2026, 11, 10, 21, 6))], 'after the close').toEqual([true, false])
      vi.setSystemTime(Date.UTC(2026, 11, 13, 18, 0))                                      // Sunday
      expect([on('W', Date.UTC(2026, 11, 11, 20, 59)), on('W', Date.UTC(2026, 11, 11, 22, 0))], 'the weekend').toEqual([true, false])
      vi.setSystemTime(Date.UTC(2026, 10, 27, 20, 0))                                      // Friday 11-27 15:00 ET, closed at 13:00
      expect([on('W', Date.UTC(2026, 10, 27, 17, 59)), on('W', Date.UTC(2026, 10, 27, 18, 6))], 'an early close').toEqual([true, false])
      expect([on('W', null), on('M', undefined)], 'no saved time').toEqual([true, true])
      // (2026-12-10) never without the device's copy to take its place, nor once there is no answer to wait for
      const was = Date.UTC(2026, 10, 27, 17, 59)
      for (const [name, o] of [['no device store', { device: null }], ['its packs are not here', { packs: false }], ['the request failed', { error: 'network' }], ['the wait ran out', { release: true }]]) expect(on('W', was, o), name).toBe(false)
      expect(on('W', was, { release: true, later: 61_000 }), 'a later visit waits again').toBe(true)
    } finally { setDeviceWmNamed(false) }
  })
})
