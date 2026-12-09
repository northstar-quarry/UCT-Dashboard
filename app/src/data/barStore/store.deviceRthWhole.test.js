// A SHORT DEVICE COPY THAT IS THE WHOLE SERIES COVERS THE VIEW (2026-12-07), through the real store (registry + reducer +
// persist) and the real prefetch facade. Measured on production 2026-12-07: every typed ticker that painted late was a
// thin or young series (4 to 225 regular-session 5m rows on the server), its device copy short of the 600 rows a view
// needs, so the chart waited 100-700 ms on the network for rows that do not exist. The pack now names such a copy
// (deviceStore/source.js `rthWholeFrom`) and the rows the view asks about are covered:
//   RW1 (red first) a named 5m copy of 78 rows covers the view (heldRows = what was asked), regular hours
//   RW2 the same copy NOT named: its 78 rows, as before
//   RW3 the extended-hours view of a named copy: its rows, as before (the copy holds the regular session only)
//   RW4 once the server's answer is the entry, the name no longer speaks for it, and a shorter answer (the serve path's
//       first read of a thin ticker reaches ~30 days) removes none of the copy's older rows
//   RW5 (red first) the 1h regular-session key (every row of it is a regular-session row): a named copy of 14 rows
//       covers the view; not named, its 14 rows (desktop run 2026-12-07: thin typed tickers waited on the network at 1h)
//   RW6 (red first) THE NAME IS READ IN THE WAKE THE COPY'S LANDING GIVES (typed-gap, 2026-12-09). The switch's waiter
//       (prefetch.watch, hooks/useSymbolHandoff) asks paintsWholeNow INSIDE the dispatch that lands the device copy, the
//       only wake it gets before the server answers. The name was written after that dispatch, so the waiter read the
//       named copy as short and the switch waited on the network: 36 of the 192 typed misses of 2026-12-08 (abl runs,
//       build 20261208T0213Z) were named-whole copies, 41-43% of the named-whole typed charts painted late against
//       2-4% of the deep ones. In that wake the copy now covers the view, at 5m and at 1h.
//   RW7 (review of #4356) A NAMED COPY THE REDUCER REFUSES LEAVES NO NAME BEHIND. The name is written before the dispatch
//       (RW6), so the refusal branch must put the old one back: a newer named copy on another price basis (its shared rows
//       rescaled: reducer applyLocal refuses it, the held unnamed copy stays) must not make that unnamed copy read whole.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                 // Wed 2026-11-18 21:00 ET (after the build)
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000         // that session's 09:30 ET
const ROWS = Array.from({ length: 78 }, (_, i) => ({ t: OPEN + i * 300, o: 5 + i / 100, h: 5.1 + i / 100, l: 4.9 + i / 100, c: 5.05 + i / 100, v: 100 + i }))

const HOURS = Array.from({ length: 14 }, (_, i) => ({ t: OPEN - 86400 * (i < 7 ? 1 : 0) + (i % 7) * 3600, o: 5, h: 5.1, l: 4.9, c: 5.05, v: 100 + i })).sort((a, b) => a.t - b.t)

function fakeDevice({ named }) {
  const through = Date.UTC(2026, 10, 19) / 1000
  const of = (rows) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: named ? rows[0].t : null })
  const hit = (s, t) => (s !== 'THIN' ? null : t === '5' ? of(ROWS) : t === '60' ? of(HOURS) : null)
  return { peek: vi.fn((s, t) => hit(s, t)), read: vi.fn(async (s, t) => hit(s, t)) }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT) })
afterEach(() => { vi.useRealTimers() })

function boot(device) {
  const request = vi.fn(() => new Promise(() => {}))        // the server never answers: the device copy decides
  const store = createBarStore({
    request, device, io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
async function landed(named) {
  const b = boot(fakeDevice({ named }))
  await b.pf.deviceWarm('THIN', '5')
  await vi.advanceTimersByTimeAsync(20)
  const key = keyOf({ sym: 'THIN', tf: '5' })
  expect(b.store.peek(key)?.source).toBe('device')
  expect(b.store.peek(key).bars.length + (b.store.peek(key).developing ? 1 : 0)).toBe(78)
  return { ...b, key }
}

describe('a named short device copy covers a regular-hours view', () => {
  it('RW1 (red first) the named copy covers what the view asks for', async () => {
    const { store, pf, key } = await landed(true)
    expect(store.persist.deviceRthWhole(key)).toBe(true)
    expect(pf.heldRows('THIN', '5', { showExtended: false })).toBe(COVER_ROWS)
    expect(pf.heldRows('THIN', '5', { showExtended: false, upTo: 825 })).toBe(825)
  })

  it('RW2 the same copy not named: its own rows', async () => {
    const { store, pf, key } = await landed(false)
    expect(store.persist.deviceRthWhole(key)).toBe(false)
    expect(pf.heldRows('THIN', '5', { showExtended: false })).toBe(78)
  })

  it('RW3 the extended-hours view counts the rows it holds', async () => {
    const { pf } = await landed(true)
    expect(pf.heldRows('THIN', '5', { showExtended: true })).toBe(78)
  })

  it('RW4 the server\'s answer replaces the copy: the name no longer speaks for the entry', async () => {
    const { store, pf, key } = await landed(true)
    const s = store.peek(key)
    store.registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: s.gen, payload: { ticker: 'THIN', tf: '5', bars: ROWS.slice(-40) } })
    expect(store.peek(key).source).not.toBe('device')
    expect(store.persist.deviceRthWhole(key)).toBe(false)
    // ...and the answer's 40 rows never take the copy's older rows off the chart (the entry still holds all 78)
    expect(store.peek(key).bars.length + (store.peek(key).developing ? 1 : 0)).toBe(78)
    expect(pf.heldRows('THIN', '5', { showExtended: false })).toBe(78)
  })

  it('RW5 (red first) the 1h regular-session key: a named short copy covers the view, an unnamed one counts its rows', async () => {
    for (const named of [true, false]) {
      memClear(); fakeDb._clear()
      const b = boot(fakeDevice({ named }))
      await b.pf.deviceWarm('THIN', '60')
      await vi.advanceTimersByTimeAsync(20)
      const key = keyOf({ sym: 'THIN', tf: '60' })
      expect(b.store.peek(key)?.source).toBe('device')
      const held = b.store.peek(key).bars.length + (b.store.peek(key).developing ? 1 : 0)
      expect(held).toBe(14)
      expect(b.pf.heldRows('THIN', '60', { showExtended: false })).toBe(named ? COVER_ROWS : 14)
    }
  })

  it('RW6 (red first) the waiter woken by the landing reads the named copy as covering the view, at 5m and 1h', async () => {
    for (const [tf, rows] of [['5', 78], ['60', 14]]) {
      for (const named of [true, false]) {
        memClear(); fakeDb._clear()
        const b = boot(fakeDevice({ named }))
        const key = keyOf({ sym: 'THIN', tf })
        const seen = []
        // the switch's own waiter: woken inside the dispatch that lands the copy (prefetch.watch)
        const off = b.pf.watch('THIN', tf, { showExtended: false }, () => {
          if (b.store.peek(key)?.source === 'device') seen.push(b.pf.heldRows('THIN', tf, { showExtended: false }))
        })
        expect(off).toBeTypeOf('function')
        await b.pf.deviceWarm('THIN', tf)
        await vi.advanceTimersByTimeAsync(20)
        off()
        expect(b.store.peek(key)?.source).toBe('device')
        // the FIRST wake on the device copy is the one that decides (nothing else wakes it before the server answers)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen[0]).toBe(named ? COVER_ROWS : rows)
      }
    }
  })

  it('RW7 a named copy the reducer refuses leaves the held unnamed copy unnamed (the refusal puts the name back)', async () => {
    const through = Date.UTC(2026, 10, 19) / 1000
    const of = (rows, named, thr) => ({ rows, n: rows.length, through: thr, savedAt: thr * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: named ? rows[0].t : null })
    let cur = of(ROWS, false, through)                       // first: the unnamed copy
    const hit = (s, t) => (s === 'THIN' && t === '5' ? cur : null)
    const b = boot({ peek: vi.fn((s, t) => hit(s, t)), read: vi.fn(async (s, t) => hit(s, t)) })
    const key = keyOf({ sym: 'THIN', tf: '5' })
    await b.pf.deviceWarm('THIN', '5')
    await vi.advanceTimersByTimeAsync(20)
    const held = b.store.peek(key)
    expect(held?.source).toBe('device')
    expect(b.store.persist.deviceRthWhole(key)).toBe(false)
    // a NEWER copy, named, starting at the same first bar, its rows on another basis (every price doubled)
    const doubled = ROWS.map((r) => ({ ...r, o: r.o * 2, h: r.h * 2, l: r.l * 2, c: r.c * 2 }))
    cur = of(doubled, true, through + 60)
    await b.store.persist.refreshDevice(key)
    await vi.advanceTimersByTimeAsync(20)
    // (non-vacuity: the reducer refused it, the held copy is the entry still)
    expect(b.store.peek(key)).toBe(held)
    expect(b.store.persist.deviceRthWhole(key)).toBe(false)
    expect(b.pf.heldRows('THIN', '5', { showExtended: false })).toBe(78)
  })
})
