// WHAT AN EXTENDED CHART'S ROWS ARE (prefetch extCopyIn, 2026-12-29), through the real store: the device's extended-hours
// copy alone, that copy with a server answer on it, or neither. Field data only (the switch report's `ethp`), so the read
// must leave no trace: above all not the session note, which decides which copy the next device read of a key asks for.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours, askerExtended, noteChartSession } from '../deviceStore/extHours'
import { setViewShowExtended } from '../../utils/viewSession'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                     // Wed 2026-11-18 21:00 ET
const CLOSE_20 = Date.UTC(2026, 10, 19, 1, 0) / 1000           // 20:00 ET

/** The newest `n` bars of `step` seconds before 20:00 ET, 04:00-20:00 ET days. */
function both(n, step = 300) {
  const out = []
  for (let t = CLOSE_20 - step; out.length < n; t -= step) {
    const etMin = ((t - 5 * 3600) % 86400) / 60                // (EST)
    const day = new Date((t - 5 * 3600) * 1000).getUTCDay()
    if (day !== 0 && day !== 6 && etMin >= 240 && etMin < 1200) out.unshift({ t, o: 5, h: 5.1, l: 4.9, c: 5.05, v: 100 })
  }
  return out
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false) })

function boot() {
  const device = { peek: vi.fn(() => null), read: vi.fn(async () => null) }
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const send = (key, type, payload) => store.registry.dispatch(key, { type, key, gen: store.registry.getSnapshot(key).gen, payload })
  const [sym] = ['AAA']
  /** The device's copy of `tf`: both sessions (`ext`) or the regular one, on the key a chart of that session reads. */
  const copy = (tf, ext, rows) => send(keyOf({ sym, tf, session: ext ? 'eth' : 'rth' }), ACTION.DEVICE_HIT,
    { sym, bars: ext ? rows : rows.filter((r) => isRthBar(r.t)), through: CLOSE_20, ...(ext ? { eth: true } : {}) })
  /** The server's full answer to an extended chart of `tf`. */
  const answer = (tf, rows, step) => send(keyOf({ sym, tf, session: 'eth' }), ACTION.REST_FULL, {
    bars: rows, contract: 1, grid: 'eth-clock', session: 'eth', cache_key: `b1:AAA:${tf}:eth-clock`, series_rev: 1000, history_rev: 5,
    verified_through: rows.at(-1).t + step, complete_through: rows.at(-1).t + step, tail_status: 'verified', developing: null })
  return { store, device, request, copy, answer, pf: createPrefetch({ store, tickerMeta: () => {} }) }
}

describe('what an extended chart was drawn from', () => {
  it("'copy' while the extended copy stands alone, 'joined' once the server answered on it, 'none' with no copy", () => {
    const b = boot()
    expect(b.pf.extCopyIn('AAA', '5'), 'nothing held').toBe('none')
    b.copy('5', true, both(COVER_ROWS))
    const s = b.store.registry.peek(keyOf({ sym: 'AAA', tf: '5' }))
    expect([s.deviceRows, s.deviceExt, s.restSeen], 'NON-VACUITY: the copy is on the entry').toEqual([true, true, false])
    expect(b.pf.extCopyIn('AAA', '5')).toBe('copy')
    b.answer('5', both(300), 300)
    expect(b.store.registry.peek(keyOf({ sym: 'AAA', tf: '5' })).restSeen, 'NON-VACUITY: the server answered').toBe(true)
    expect(b.pf.extCopyIn('AAA', '5')).toBe('joined')
    const server = boot()
    server.answer('5', both(300), 300)
    expect(server.pf.extCopyIn('AAA', '5'), "the server's answer alone").toBe('none')
  })

  it("a regular-hours copy is never an extended one, alone or joined onto it", () => {
    const b = boot()
    b.copy('5', false, both(COVER_ROWS * 2))
    expect(b.store.registry.peek(keyOf({ sym: 'AAA', tf: '5' })).deviceRows, 'NON-VACUITY').toBe(true)
    expect(b.pf.extCopyIn('AAA', '5')).toBe('none')
    const c = boot()
    c.copy('5', true, both(COVER_ROWS))
    c.copy('5', false, both(COVER_ROWS * 2))
    expect(c.pf.extCopyIn('AAA', '5')).toBe('none')
  })

  it("60m: the extended chart's own key, never the regular one's; a custom timeframe reads its base's", () => {
    const b = boot()
    b.copy('60', false, both(COVER_ROWS, 1800).filter((r) => (r.t - 1800) % 3600 === 0))
    expect(b.pf.extCopyIn('AAA', '60')).toBe('none')
    expect(b.pf.extCopyIn('AAA', '240')).toBe('none')
    b.copy('60', true, both(COVER_ROWS, 3600))
    expect(b.pf.extCopyIn('AAA', '60')).toBe('copy')
    expect(b.pf.extCopyIn('AAA', '240')).toBe('copy')
  })

  it('null where no such copy exists: daily and longer, no symbol, no timeframe', () => {
    const b = boot()
    for (const tf of ['D', 'W', 'M']) expect(b.pf.extCopyIn('AAA', tf), tf).toBeNull()
    expect([b.pf.extCopyIn('', '5'), b.pf.extCopyIn('AAA', null)]).toEqual([null, null])
  })

  it("asks nothing and leaves no trace: not even the note of which session's copy the key's next read asks for", () => {
    const b = boot()
    b.copy('5', true, both(COVER_ROWS))
    const key = keyOf({ sym: 'AAA', tf: '5' })
    noteChartSession(key, false)                                // a regular-hours chart read this key last
    const [held, rev] = [b.store.registry.peek(key), b.store.registry.rev()]
    expect(b.pf.extCopyIn('AAA', '5')).toBe('copy')
    expect(b.pf.extCopyIn('BBB', '5')).toBe('none')
    expect(askerExtended(key), 'the next device read is still the regular copy').toBe(false)
    expect([b.store.registry.peek(key), b.store.registry.rev()]).toEqual([held, rev])
    expect(b.store.registry.has(keyOf({ sym: 'BBB', tf: '5' })), 'no entry made').toBe(false)
    expect([b.device.peek, b.device.read, b.request].map((f) => f.mock.calls.length)).toEqual([0, 0, 0])
  })
})
