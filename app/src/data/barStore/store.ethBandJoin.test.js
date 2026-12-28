// ⛔⛔ RULE 3 (2026-12-26, extBand.js) THROUGH THE REAL STORE: a regular-hours device copy joins an entry holding the x-slot
// (both sessions) copy only for a REGULAR-HOURS asker. For an extended chart (here under the 24-hour view, where the device
// reads the regular slot: extHours.deviceSlotFor) the main pack's rows below the x-slot copy's oldest would be the only
// rows of their days (a band the lake never fills), and the join took `deviceExt` away from a chart already painted.
//   EJ1 an extended asker: the regular copy is not joined; the entry keeps the x-slot copy alone (`deviceExt`)
//   EJ2 a regular-hours asker: it joins, as before (the regular chart gets the rows it draws)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { setViewShowExtended, holdOvernightView } from '../../utils/viewSession'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                     // Wed 2026-11-18 21:00 ET
const CLOSE_20 = Date.UTC(2026, 10, 19, 1, 0) / 1000           // 20:00 ET
function both(n, end = CLOSE_20) {
  const out = []
  for (let t = end - 300; out.length < n; t -= 300) {
    const etMin = ((t - 5 * 3600) % 86400) / 60
    const day = new Date((t - 5 * 3600) * 1000).getUTCDay()
    if (day !== 0 && day !== 6 && etMin >= 240 && etMin < 1200) out.unshift({ t, o: 5, h: 5.1, l: 4.9, c: 5.05, v: 100 })
  }
  return out
}
const hit = (rows, through, eth) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, ...(eth ? { eth: true } : {}) })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false) })

function boot(copies) {
  const device = { peek: vi.fn((s, t) => copies[t] ?? null), read: vi.fn(async (s, t) => copies[t] ?? null) }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { store, pf, device, asked: () => device.read.mock.calls.map((c) => c[1]) }
}
const KEY = keyOf({ sym: 'AAA', tf: '5' })
const X = both(COVER_ROWS)
const MAIN = both(COVER_ROWS * 4).filter((r) => isRthBar(r.t))
const copies = () => ({ e5: hit(X, CLOSE_20, true), 5: hit(MAIN, CLOSE_20, false) })

describe('rule 3: the regular-hours join onto an x-slot copy', () => {
  it('EJ1 an extended asker never joins the regular copy', async () => {
    const b = boot(copies())
    await b.pf.deviceWarm('AAA', '5', { showExtended: true })
    await vi.advanceTimersByTimeAsync(20)
    const before = b.store.registry.peek(KEY)
    expect(before.deviceExt).toBe(true)
    const letGo = holdOvernightView()                          // (the device reads the regular slot now)
    try {
      await b.pf.deviceWarm('AAA', '5', { showExtended: true })
      await vi.advanceTimersByTimeAsync(20)
    } finally { letGo() }
    expect(b.asked(), 'NON-VACUITY: the regular copy was read').toContain('5')
    const s = b.store.registry.peek(KEY)
    expect(s.deviceExt).toBe(true)
    expect(s.bars[0].t).toBe(X[0].t)
  })

  it('EJ2 a regular-hours asker joins it, as before', async () => {
    const b = boot(copies())
    await b.pf.deviceWarm('AAA', '5', { showExtended: true })
    await vi.advanceTimersByTimeAsync(20)
    await b.pf.deviceWarm('AAA', '5', { showExtended: false })
    await vi.advanceTimersByTimeAsync(20)
    const s = b.store.registry.peek(KEY)
    expect(s.bars[0].t).toBe(MAIN[0].t)
    expect(s.deviceExt).toBe(false)
  })
})
