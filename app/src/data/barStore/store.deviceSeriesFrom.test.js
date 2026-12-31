// FIX 2 (2026-12-09): A SHORT DEVICE COPY THE SERVER STATES WHOLE PAINTS WHOLE. The device packs now carry the server's own
// `series_from` (the trailer key, deviceStore/source.js `seriesFrom`), and a device hit hands it to the reducer's one rule
// for it (`wholeFrom`, the #4378 rule: only from series_from), so the handoff's proof (useSymbolHandoff paintsWholeNow:
// rows >= need, or prefetch.holdsWholeSeries) holds for a thin or young name, 1m included. Through the real store and
// prefetch, a fake device source; Saturday, the device copy fresh through Friday's close.
//   W1 a short 5m / 1m device copy stated whole: the entry's wholeFrom is the server's value, holdsWholeSeries true;
//      the same copy unstated: false (as before)
//   W2 a join onto a DEEPER saved copy whose shared rows prove one basis: the mark stands on the joined entry
//   W3 ...onto one with an interior hole (`localHoleFrom`): the device's mark drops (the joined rows are not continuous)
//   W4 another price basis: no join and no mark (2026-12-30: neither of the two copies is left, reducer `_disputes`)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SAT = Date.UTC(2026, 10, 21, 20, 50)                 // Sat 2026-11-21 15:50 ET
const WED = '2026-11-18', THU = '2026-11-19', FRI = '2026-11-20'
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const THROUGH = dayUnix(FRI) + 86400
const etOpen = (iso) => dayUnix(iso) + 14 * 3600 + 30 * 60
const px = (t, k = 1) => { const i = (t / 60) % 23; const o = (50 + i / 4) * k; return { o, h: o + 0.5 * k, l: o - 0.5 * k, c: o + 0.25 * k, v: 1000 + i } }
/** The first `n` regular-session buckets of `mins` minutes on `iso` (default: the whole session). */
function rth(iso, mins, n = Math.ceil(390 / mins), k = 1) {
  const out = []
  for (let i = 0; i < n; i++) { const t = etOpen(iso) + i * mins * 60; out.push({ t, ...px(t, k) }) }
  return out
}

function fakeDevice(rows, tf, seriesFrom = null) {
  let cached = false
  const hit = () => ({ rows, through: THROUGH, savedAt: THROUGH * 1000, seriesFrom })
  return {
    peek: vi.fn((s, t) => (cached && s === 'NEWB' && t === tf ? hit() : null)),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => {
      if (s !== 'NEWB' || t !== tf) { resolve(null); return }
      cached = true
      resolve(hit())
    }, 5))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(SAT) })
afterEach(() => { vi.useRealTimers() })

function boot(device, tf) {
  const io = {
    idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {},
  }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, key: keyOf({ sym: 'NEWB', tf }), pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
const RTH = { showExtended: false }

describe('a short device copy the server states whole', () => {
  for (const [tf, mins] of [['5', 5], ['1', 1]]) {
    it(`W1 ${tf}m: the entry holds the server's mark and the whole-series proof holds; unstated, it does not`, async () => {
      const DEV = [...rth(THU, mins), ...rth(FRI, mins)]       // a young listing: two sessions, every bar there is
      const FROM = DEV[0].t
      const a = boot(fakeDevice(DEV, tf, FROM), tf)
      a.pf.deviceWarm('NEWB', tf)
      await vi.advanceTimersByTimeAsync(10)
      const s = a.store.peek(a.key)
      expect(s.source).toBe('device')
      expect(s.wholeFrom).toBe(FROM)
      expect(a.pf.heldRows('NEWB', tf, { ...RTH, upTo: 2000 })).toBeLessThan(2000)   // short of a deep view...
      expect(a.pf.holdsWholeSeries('NEWB', tf, RTH)).toBe(true)                    // ...and proved whole
      a.store.dispose()
      const b = boot(fakeDevice(DEV, tf, null), tf)
      b.pf.deviceWarm('NEWB', tf)
      await vi.advanceTimersByTimeAsync(10)
      expect(b.store.peek(b.key).source).toBe('device')
      expect(b.store.peek(b.key).wholeFrom).toBeNull()
      expect(b.pf.holdsWholeSeries('NEWB', tf, RTH)).toBe(false)
      b.store.dispose()
    })
  }
})

describe('a device copy stated whole joining a deeper saved copy (5m)', () => {
  const SAVED = [...rth(WED, 5), ...rth(THU, 5)]               // a saved copy the lake / pack left: Wed and Thu
  const DEV = [...rth(THU, 5), ...rth(FRI, 5)]                 // the device: Thu and Fri (Thu shared)
  const FROM = SAVED[0].t                                      // the server: the series starts Wednesday

  it('W2 shared rows that prove one basis: joined, the mark stands, the proof holds', async () => {
    const { store, pf, key } = boot(fakeDevice(DEV, '5', FROM), '5')
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { sym: 'NEWB', bars: SAVED } })
    expect(store.peek(key).wholeFrom).toBeNull()
    pf.deviceWarm('NEWB', '5')
    await vi.advanceTimersByTimeAsync(10)
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars[0].t).toBe(FROM)
    expect(s.bars.length).toBe(78 * 3)
    expect(s.wholeFrom).toBe(FROM)
    expect(pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(true)
    store.dispose()
  })

  it('W3 the saved copy holds an interior hole: joined, but the device\'s mark drops', async () => {
    const { store, pf, key } = boot(fakeDevice(DEV, '5', FROM), '5')
    const holed = SAVED.filter((r, i) => i < 30 || i >= 40)
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { sym: 'NEWB', bars: holed, repair_from: holed[29].t } })
    expect(store.peek(key).localHoleFrom).toBe(holed[29].t)
    pf.deviceWarm('NEWB', '5')
    await vi.advanceTimersByTimeAsync(10)
    const s = store.peek(key)
    expect(s.source).toBe('device')                            // (NON-VACUITY: the join happened)
    expect(s.wholeFrom).toBeNull()
    expect(pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    store.dispose()
  })

  it('W4 another price basis (a split between the two): neither is left, no mark', async () => {
    const { store, pf, key } = boot(fakeDevice(DEV, '5', FROM), '5')
    const split = [...rth(WED, 5, 78, 2), ...rth(THU, 5, 78, 2)]
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { sym: 'NEWB', bars: split } })
    expect(store.peek(key).bars.length, 'NON-VACUITY: the saved copy is held').toBe(split.length)
    pf.deviceWarm('NEWB', '5')
    await vi.advanceTimersByTimeAsync(10)
    expect([store.peek(key).priceDispute, store.peek(key).bars.length]).toEqual([true, 0])
    expect(store.peek(key).wholeFrom).toBeNull()
    expect(pf.holdsWholeSeries('NEWB', '5', RTH)).toBe(false)
    store.dispose()
  })
})
