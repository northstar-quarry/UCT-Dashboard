// (2026-12-09) THE DEVICE COPY'S LEDGER (deviceStore/keyDiag), through the real store (registry + reducer + persist +
// network) with a fake device source and a fake request. It must tell apart the two ways a deep device copy lost the key to a
// short server answer in the 2026-12-08 A/B:
//   KD1 (a) the device read lands AFTER the answer: the read (with its row count) and the refusal `join:answered` are
//       recorded, the answer before them, and no hit
//   KD2 (b) the copy lands first and the answer drops its rows by the price-basis rule (a rescaled basis): the hit and the
//       `basis-drop` with the number of rows dropped are recorded
//   KD0 with the ledger off nothing is recorded (a member's page: one boolean test a note)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { setKeyDiag, keyDiagSummary, keyDiagLog } from '../deviceStore/keyDiag'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000               // Wed 2026-11-18 09:30 ET
const T = (etMin) => OPEN + (etMin - 570) * 60
const NOW = T(691) * 1000                                         // 11:31:00 ET
const bar = (m, k = 1) => ({ t: T(m), o: 50 * k, h: 50.5 * k, l: 49.5 * k, c: 50.25 * k, v: 1000 })
const closedTo = (lastM, fromM = 570, k = 1) => { const o = []; for (let m = fromM; m <= lastM; m += 5) o.push(bar(m, k)); return o }
const DEVICE = { rows: [...closedTo(685), bar(690)], through: T(691), savedAt: T(691) * 1000, formingT: T(690) }
const answer = (k = 1, extra = {}) => ({
  ticker: 'NEWB', tf: '5', bars: closedTo(685, 600, k), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NEWB:5:eth-clock',
  series_rev: 1000, history_rev: 1, verified_through: T(690), tail_status: 'verified', developing: null, ...extra,
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); setKeyDiag(true) })
afterEach(() => { vi.useRealTimers(); setKeyDiag(null) })

function boot({ request, peek, read }) {
  const device = { peek: vi.fn(peek), read: vi.fn(read) }
  const store = createBarStore({
    request, device, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: vi.fn(async () => {}), memPutMonotonic: vi.fn(() => {}) },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { store, device, key: keyOf({ sym: 'NEWB', tf: '5' }) }
}
const mine = (s, t) => s === 'NEWB' && String(t) === '5'

describe('the device copy ledger tells a late read from a basis drop', () => {
  it('KD1 (a) the read lands after the answer: the read and the refusal join:answered are recorded, no hit', async () => {
    const w = boot({
      request: vi.fn(() => new Promise((r) => setTimeout(() => r(answer()), 10))),
      peek: () => null,
      read: (s, t) => new Promise((r) => setTimeout(() => r(mine(s, t) ? DEVICE : null), 50)),
    })
    const off = w.store.subscribe(w.key, () => {})
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.store.peek(w.key).restSeen).toBe(true)
    expect(w.device.read).toHaveBeenCalled()                         // (non-vacuity: the read was made)
    const log = keyDiagLog(w.key)
    const iAns = log.findIndex((e) => e.k === 'answer')
    const iRead = log.findIndex((e) => e.k === 'read' && e.d.n > 0)
    expect(iAns).toBeGreaterThanOrEqual(0)
    expect(iRead).toBeGreaterThan(iAns)                              // the answer first, then the copy
    const sum = keyDiagSummary(w.key)
    expect(sum.had).toBe(true)
    expect(sum.readMs).toBeTypeOf('number')
    expect(sum.refused).toBe('join:answered')
    expect(sum.hitT).toBe(null)
    expect(sum.basisDrop).toBe(0)
    off()
    w.store.dispose()
  })

  it('KD2 (b) the copy lands first and the answer drops its rows (a rescaled basis): the hit and basis-drop with the count', async () => {
    const w = boot({
      request: vi.fn(() => new Promise((r) => setTimeout(() => r(answer(2, { adj_basis: 'a1' })), 20))),
      peek: (s, t) => (mine(s, t) ? DEVICE : null),
      read: async (s, t) => (mine(s, t) ? DEVICE : null),
    })
    const off = w.store.subscribe(w.key, () => {})
    await vi.advanceTimersByTimeAsync(5)
    expect(w.store.peek(w.key).source).toBe('device')               // (non-vacuity: the copy held the key first)
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.store.peek(w.key).restSeen).toBe(true)
    expect(w.store.peek(w.key).bars.some((b) => b.src === 'local')).toBe(false)   // (the rows really went)
    const sum = keyDiagSummary(w.key)
    expect(sum.had).toBe(true)
    expect(sum.hitT).toBeTypeOf('number')
    expect(sum.basisDrop).toBeGreaterThan(0)
    const drop = keyDiagLog(w.key).find((e) => e.k === 'basis-drop')
    const ans = keyDiagLog(w.key).find((e) => e.k === 'answer')
    expect(drop.d.rows).toBe(ans.d.local[0] - ans.d.local[1])
    off()
    w.store.dispose()
  })

  it('KD0 the ledger off: the same late read records nothing', async () => {
    setKeyDiag(false)
    const w = boot({
      request: vi.fn(() => new Promise((r) => setTimeout(() => r(answer()), 10))),
      peek: () => null,
      read: (s, t) => new Promise((r) => setTimeout(() => r(mine(s, t) ? DEVICE : null), 50)),
    })
    const off = w.store.subscribe(w.key, () => {})
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.device.read).toHaveBeenCalled()
    expect(keyDiagLog(w.key)).toEqual([])
    expect(keyDiagSummary(w.key)).toBe(null)
    off()
    w.store.dispose()
  })
})
