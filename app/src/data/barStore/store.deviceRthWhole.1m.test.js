// A SHORT 1m DEVICE COPY THE PACK NAMES WHOLE COVERS A REGULAR-HOURS VIEW (2026-12-28): the client half of the
// worker's FFSEED_1M_WHOLE (api/services/ffseed_onemin_depth.py, THE 1m LISTING PROOF), through the real store
// (registry + reducer + persist) and the real prefetch facade, as store.deviceRthWhole.test.js does for 5m and 1h.
// The 1m pack named no copy until that switch, so no test had asked the question at 1m. NO CLIENT CODE CHANGED for it:
// these cases pin that the name is read for a 1m key exactly as for the others, so the worker's mark is enough.
//   M1 a named 1m copy of 71 rows covers what the view asks (heldRows = what was asked), regular hours
//   M2 the same copy NOT named: its 71 rows (the switch then waits, as before)
//   M3 the extended-hours view of a named copy: its rows (the copy holds the regular session only)
//   M4 once the server's answer is the entry the name no longer speaks for it, and a shorter answer (the serve path's
//      own 1m reach is 60 days) takes none of the copy's older rows off the chart
//   M5 the waiter woken by the copy's landing reads the named copy as covering the view (the one wake it gets)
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
const N = 71
// a thin name: 71 regular-session minutes of the session, every fifth minute from the open
const MINUTES = Array.from({ length: N }, (_, i) => ({ t: OPEN + i * 300, o: 5 + i / 100, h: 5.1 + i / 100, l: 4.9 + i / 100, c: 5.05 + i / 100, v: 100 + i }))

function fakeDevice({ named }) {
  const through = Date.UTC(2026, 10, 19) / 1000
  const of = (rows) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: named ? rows[0].t : null })
  const hit = (s, t) => (s === 'THIN' && t === '1' ? of(MINUTES) : null)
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
const heldOf = (store, key) => store.peek(key).bars.length + (store.peek(key).developing ? 1 : 0)
async function landed(named) {
  const b = boot(fakeDevice({ named }))
  await b.pf.deviceWarm('THIN', '1')
  await vi.advanceTimersByTimeAsync(20)
  const key = keyOf({ sym: 'THIN', tf: '1' })
  expect(b.store.peek(key)?.source).toBe('device')
  expect(heldOf(b.store, key)).toBe(N)
  return { ...b, key }
}

describe('a named short 1m device copy covers a regular-hours view', () => {
  it('M1 the named copy covers what the view asks for', async () => {
    const { store, pf, key } = await landed(true)
    expect(N).toBeLessThan(COVER_ROWS)
    expect(store.persist.deviceRthWhole(key)).toBe(true)
    expect(pf.heldRows('THIN', '1', { showExtended: false })).toBe(COVER_ROWS)
    expect(pf.heldRows('THIN', '1', { showExtended: false, upTo: 845 })).toBe(845)
  })

  it('M2 the same copy not named: its own rows', async () => {
    const { store, pf, key } = await landed(false)
    expect(store.persist.deviceRthWhole(key)).toBe(false)
    expect(pf.heldRows('THIN', '1', { showExtended: false })).toBe(N)
  })

  it('M3 the extended-hours view counts the rows it holds', async () => {
    const { pf } = await landed(true)
    expect(pf.heldRows('THIN', '1', { showExtended: true })).toBe(N)
  })

  it('M4 the answer of the server replaces the copy: the name no longer speaks, and no older row leaves the chart', async () => {
    const { store, pf, key } = await landed(true)
    const s = store.peek(key)
    store.registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: s.gen, payload: { ticker: 'THIN', tf: '1', bars: MINUTES.slice(-40) } })
    expect(store.peek(key).source).not.toBe('device')
    expect(store.persist.deviceRthWhole(key)).toBe(false)
    expect(heldOf(store, key)).toBe(N)
    expect(pf.heldRows('THIN', '1', { showExtended: false })).toBe(N)
  })

  it('M5 the waiter woken by the landing reads the named copy as covering the view', async () => {
    for (const named of [true, false]) {
      memClear(); fakeDb._clear()
      const b = boot(fakeDevice({ named }))
      const key = keyOf({ sym: 'THIN', tf: '1' })
      const seen = []
      const off = b.pf.watch('THIN', '1', { showExtended: false }, () => {
        if (b.store.peek(key)?.source === 'device') seen.push(b.pf.heldRows('THIN', '1', { showExtended: false }))
      })
      expect(off).toBeTypeOf('function')
      await b.pf.deviceWarm('THIN', '1')
      await vi.advanceTimersByTimeAsync(20)
      off()
      expect(b.store.peek(key)?.source).toBe('device')
      expect(seen.length).toBeGreaterThan(0)
      expect(seen[0]).toBe(named ? COVER_ROWS : N)
    }
  })
})
