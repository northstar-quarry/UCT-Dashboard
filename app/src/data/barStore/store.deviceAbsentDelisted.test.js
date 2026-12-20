// A DELISTED SYMBOL SAYS WHAT THE SERVER WILL SAY, AT ONCE (2026-12-08). Synthetic symbols only. Through the real store
// (registry + reducer + persist + network) and the real prefetch facade, with a fake device source that answers
// `absent` / `absentReason` as deviceStore/source.js does. The contract:
//   SD1 a symbol the list names under `delisted`: the switch's own look finds the server's own answer shape in the same
//       call (unavailable, reason `delisted`), provisional and not a server answer; the request still leaves
//   SD2 the server's answer (`no_data`, reason `delisted`) confirms it: a server answer now, and the reason the chart reads
//       never changed between the claim and the answer
//   SD3 a symbol of the plain list, a source without the read (an older client), a reason read that throws or says
//       nothing: the plain claim, exactly as before
//   SD4 never on an entry holding rows; rows that arrive end the claim and its reason
//   SD6 (2026-12-20) an entry holding the LAKE'S rows alone (a delisted symbol's old history) takes the claim, rows and all
//   SD5 the reducer alone: the claim carries the reason it is handed (a non-empty string), else the plain reason
// (The chart reads `noDataReason` as its answer's `reason` (useBarSnapshotBars `data`), and StockChart's note keys on it.)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, STATUS, ACTION } from './types'
import { reduce, initialState } from './reducer'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear, memPutMonotonic as realMemPut } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 2026-11-10 09:30 ET
const AFTER_CLOSE = (OPEN + 7.5 * 3600) * 1000          // 17:00 ET
const SYM = 'DEADCO'
const rows = (n = 12) => Array.from({ length: n }, (_, i) => ({ t: OPEN + (78 - n + i) * 300, o: 10, h: 10.5, l: 9.5, c: 10.25, v: 100 + i }))
/** The server's answer to a delisted symbol's intraday ask (api/services/bars_fetch.py `_get_delisted_bars_response`). */
const DELISTED = { ticker: SYM, tf: '5', bars: [], no_data: true, reason: 'delisted' }
const answer = () => ({
  ticker: SYM, tf: '5', bars: rows(), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:5:eth-clock`,
  series_rev: 9000, history_rev: 1, verified_through: OPEN + 390 * 60, complete_through: OPEN + 390 * 60,
  tail_status: 'verified', developing: null,
})
const listed = (s, t) => s === SYM && ['5', '15', '30', '60'].includes(t)

function fakeDevice({ absent = listed, reason } = {}) {
  return {
    peek: vi.fn(() => null),
    read: vi.fn(async () => null),
    absent: vi.fn(absent),
    ...(reason === undefined ? {} : { absentReason: vi.fn(reason) }),
  }
}
const delisted = (s, t) => (listed(s, t) ? 'delisted' : null)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); __resetChartSpeedForTests(); vi.useFakeTimers(); vi.setSystemTime(AFTER_CLOSE) })
afterEach(() => { vi.useRealTimers(); __resetChartSpeedForTests() })

function boot({ device, request = vi.fn(() => new Promise(() => {})), history = null } = {}) {
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: vi.fn(async () => {}), memPutMonotonic: vi.fn(() => {}) }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history,
  })
  return { store, io, request, pf: createPrefetch({ store, tickerMeta: () => {} }), key: keyOf({ sym: SYM, tf: '5' }) }
}

describe('a delisted symbol in the BarStore', () => {
  it("SD1 the switch finds the server's own answer shape in the same call; the request still leaves", async () => {
    const device = fakeDevice({ reason: delisted })
    const { store, pf, key, request } = boot({ device })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const s = store.peek(key)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.error).toBe('no_data')
    expect(s.noDataReason).toBe('delisted')
    expect(s.absentProvisional).toBe(true)
    expect(s.restSeen, 'never a server answer').toBe(false)
    expect(device.absentReason).toHaveBeenCalledWith(SYM, '5')
    expect(request, 'the look itself asks nothing').not.toHaveBeenCalled()
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(request, 'the chart still asks the server').toHaveBeenCalledTimes(1)
    off()
    store.dispose()
  })

  it("SD2 the server's answer confirms it, and the reason the chart reads never changed", async () => {
    let release
    const request = vi.fn(() => new Promise((r) => { release = () => r(DELISTED) }))
    const { store, pf, key } = boot({ device: fakeDevice({ reason: delisted }), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const reasons = []
    const off = store.subscribe(key, () => { const x = store.getSnapshot(key); reasons.push([x.status, x.noDataReason]) })
    await vi.advanceTimersByTimeAsync(1)
    expect(store.getSnapshot(key).noDataReason).toBe('delisted')
    release()
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(s.restSeen, "the server's word now").toBe(true)
    expect(s.absentProvisional).toBe(false)
    expect(s.noDataReason).toBe('delisted')
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(reasons.length, 'NON-VACUITY: the answer was published').toBeGreaterThan(0)
    expect(reasons.every(([st, r]) => st === STATUS.UNAVAILABLE && r === 'delisted'), JSON.stringify(reasons)).toBe(true)
    off()
    store.dispose()
  })

  it('SD3 the plain list, an older client, a reason read that throws or says nothing: the plain claim', () => {
    const plain = (device) => {
      const { store, pf, key } = boot({ device })
      expect(pf.noDataNow(SYM, '5')).toBe(true)
      const r = store.peek(key).noDataReason
      store.dispose()
      return r
    }
    expect(plain(fakeDevice({ reason: delisted })), 'CONTROL').toBe('delisted')
    expect(plain(fakeDevice()), 'a source without the read').toBe('no_provider_data')
    expect(plain(fakeDevice({ reason: () => null })), 'the plain list').toBe('no_provider_data')
    expect(plain(fakeDevice({ reason: () => '' }))).toBe('no_provider_data')
    expect(plain(fakeDevice({ reason: () => 7 }))).toBe('no_provider_data')
    expect(plain(fakeDevice({ reason: () => { throw new Error('boom') } }))).toBe('no_provider_data')
    // a reason without the list's yes is no claim at all
    const { store, pf, key } = boot({ device: fakeDevice({ absent: () => false, reason: delisted }) })
    expect(pf.noDataNow(SYM, '5')).toBe(false)
    expect(store.peek(key)?.absentProvisional).toBeFalsy()
    store.dispose()
  })

  it('SD4 never on an entry holding rows; rows that arrive end the claim and its reason', async () => {
    realMemPut(SYM, '5', rows(), { savedAt: AFTER_CLOSE })
    const held = boot({ device: fakeDevice({ reason: delisted }) })
    expect(held.pf.noDataNow(SYM, '5')).toBe(false)
    const h = held.store.peek(held.key)
    expect(h.bars.length, 'NON-VACUITY: the saved copy landed').toBe(rows().length)
    expect(h.absentProvisional).toBeFalsy()
    expect(h.noDataReason ?? null).toBeNull()
    held.store.dispose()
    memClear()
    const request = vi.fn(async () => answer())
    const { store, pf, key } = boot({ device: fakeDevice({ reason: delisted }), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(s.bars.length).toBe(rows().length)
    expect(s.absentProvisional).toBe(false)
    expect(s.error).toBeNull()
    expect(s.noDataReason ?? null).toBeNull()
    off()
    store.dispose()
  })

  it('SD5 the reducer alone: the claim carries the reason it is handed, and only a non-empty string', () => {
    const K = keyOf({ sym: SYM, tf: '5' })
    const ctx = { nowMs: AFTER_CLOSE, streamLive: true }
    const claim = (extra) => reduce(initialState(K, ctx), { type: ACTION.DEVICE_ABSENT, key: K, ...extra }, ctx).noDataReason
    expect(claim({ reason: 'delisted' })).toBe('delisted')
    expect(claim({})).toBe('no_provider_data')
    for (const reason of ['', null, 5, {}]) expect(claim({ reason }), String(reason)).toBe('no_provider_data')
  })
  it("SD6 an entry holding the lake's rows alone takes the claim: the switch says no data at once", async () => {
    // the lake's rows land first (a hover, a neighbour, the list not on the page yet), then the list names the symbol
    let named = false
    const history = { olderBars: vi.fn(async () => ({ bars: rows(), complete: true })) }
    const { store, pf, key } = boot({ device: fakeDevice({ absent: (sym, t) => named && listed(sym, t), reason: delisted }), history })
    const off = store.subscribe(key, () => {})
    await store.lakeSeed(key, { awaited: true })
    await vi.advanceTimersByTimeAsync(5)
    const l = store.peek(key)
    expect(l?.bars.length, 'NON-VACUITY: the lake painted').toBe(rows().length)
    expect(l.lakeOnly).toBe(true)
    expect(pf.noDataNow(SYM, '5'), 'CONTROL: not named, no claim').toBe(false)
    named = true
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const s = store.peek(key)
    expect(s.bars).toEqual([])
    expect(s.noDataReason).toBe('delisted')
    expect(s.absentProvisional).toBe(true)
    off()
    store.dispose()
  })

  it("SD7 the switch's own look (peekDisplayable) makes the same claim on a lake-only entry", async () => {
    let named = false
    const history = { olderBars: vi.fn(async () => ({ bars: rows(), complete: true })) }
    const { store, pf, key } = boot({ device: fakeDevice({ absent: (sym, t) => named && listed(sym, t), reason: delisted }), history })
    const off = store.subscribe(key, () => {})
    await store.lakeSeed(key, { awaited: true })
    await vi.advanceTimersByTimeAsync(5)
    expect(store.peek(key).lakeOnly, 'NON-VACUITY').toBe(true)
    pf.peekDisplayable(SYM, '5')
    expect(store.peek(key).bars.length, 'CONTROL: not named, the rows stay').toBe(rows().length)
    named = true
    pf.peekDisplayable(SYM, '5')
    const s = store.peek(key)
    expect(s.bars).toEqual([])
    expect(s.absentProvisional).toBe(true)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    off()
    store.dispose()
  })
})
