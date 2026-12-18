// A LIVE PRICE OPENS NO ENTRY (liveFeed `holdsNothing`, 2026-12-18). The slow-PC rig's slowest clicks (0.6-3.4 s, 2-9 a run in
// the extended sessions): a key subscribed a moment before (a hidden layer, a row ahead, the chart itself) held one forming bar
// the live price's first publish opened on the EMPTY entry, before the device's copy landed. That bar shut the copy out
// (persist `_deviceMay`: never asked; `_joinRefused` 'forming' when asked anyway) and the switch waited for the server.
// Contract, through the real store (registry + reducer + persist + network + live feed) and the real prefetch facade:
//   TS1 a live price published before the device copy lands opens no forming bar on the empty entry; the device copy then
//       takes the key and the switch's device rule paints it (no server answer)
//   TS2 once the copy holds the key, the next live price is applied as before (a forming bar after the copy's rows)
//   TS3 an EMPTY server answer (`restSeen`, no row: a name the server holds no bar of yet) still takes the live price
// (The stream's frames are not held back: liveFeed.test's ordering property.)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const NOW = (OPEN + 2 * 3600 + 70) * 1000                  // 11:31:10 ET: the 11:30 bucket is forming
const DAY = 86400
const bar = (t, i) => { const o = Math.round((50 + ((i * 7) % 13) / 4) * 100) / 100; return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
const session = (open, upto) => { const out = []; for (let i = 0; i < 78 && open + i * 300 <= upto; i++) out.push(bar(open + i * 300, i)); return out }
// the device copy: yesterday's session + today 09:30 ... 11:25, complete through the end of the 11:30 minute
const DEVICE = [...session(OPEN - DAY, Infinity), ...session(OPEN, OPEN + 2 * 3600 - 300)]
const THROUGH = OPEN + 2 * 3600 + 60

/** A device source whose read of (NEWB, 5) answers only when `land()` is called (nothing in its recently-read cache). */
const heldDevice = () => {
  const waiting = []
  const hit = { rows: DEVICE, through: THROUGH, savedAt: THROUGH * 1000 }
  return {
    land: () => { for (const r of waiting.splice(0)) r(hit) },
    peek: vi.fn(() => null),
    read: vi.fn((s, t) => (s === 'NEWB' && t === '5' ? new Promise((r) => waiting.push(r)) : Promise.resolve(null))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function boot({ device, request = vi.fn(() => new Promise(() => {})) }) {
  const prices = fakePrices(), stream = fakeStream()
  stream.st.delivering = false   // (the tick fallback is the live source while the stream is not delivering: S6)
  const store = createBarStore({
    request, device, io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream, candle: fakeCandle(), prices, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history: { olderBars: vi.fn(() => new Promise(() => {})), prime: vi.fn(), hasSymbol: vi.fn(async () => false) },
  })
  return { store, prices, request, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }), key: keyOf({ sym: 'NEWB', tf: '5' }) }
}
const tickAt = (prices, price, sec) => prices.set('NEWB', price, { trade_ts: sec * 1000 })

describe('a live price before the first copy', () => {
  it('TS1 opens no forming bar on the empty entry, and the device copy then takes the key and paints', async () => {
    const device = heldDevice()
    const { store, prices, pf, key } = boot({ device })
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(device.read).toHaveBeenCalled()                            // NON-VACUITY: the copy's read is out
    tickAt(prices, 53.1, OPEN + 2 * 3600 + 65)                         // 11:31:05 ET: a print of the forming 11:30 bucket
    expect(store.peek(key)?.developing ?? null).toBeNull()
    device.land()
    await vi.advanceTimersByTimeAsync(5)
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars.length).toBe(DEVICE.length)
    expect(pf.devicePaints('NEWB', '5', { showExtended: false })).toBe(true)
    expect(s.restSeen).toBe(false)
    off()
    store.dispose()
  })

  it('TS2 with the copy held, the next live price is applied as before', async () => {
    const device = heldDevice()
    const { store, prices, key } = boot({ device })
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(0)
    device.land()
    await vi.advanceTimersByTimeAsync(5)
    expect(store.peek(key).developing ?? null).toBeNull()
    tickAt(prices, 53.1, OPEN + 2 * 3600 + 66)
    const d = store.peek(key).developing
    expect(d?.t).toBe(OPEN + 2 * 3600)
    expect(d?.c).toBe(53.1)
    expect(d?.src).toBe(DEV_SRC.TICK)
    expect(store.peek(key).source).toBe('device')
    off()
    store.dispose()
  })

  it('TS3 an empty server answer still takes the live price', async () => {
    const answered = vi.fn(async () => ({ ticker: 'NEWB', tf: '5', bars: [], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NEWB:5:eth-clock', series_rev: 1, history_rev: 1, complete_through: null }))
    const { store, prices, key } = boot({ device: null, request: answered })
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(50)
    const s0 = store.peek(key)
    expect(s0.restSeen).toBe(true)                                     // NON-VACUITY: the empty answer landed
    expect(s0.bars.length).toBe(0)
    tickAt(prices, 53.1, OPEN + 2 * 3600 + 66)
    expect(store.peek(key).developing?.c).toBe(53.1)
    off()
    store.dispose()
  })
})
