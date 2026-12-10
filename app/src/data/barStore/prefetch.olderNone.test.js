// (2026-12-10) A THIN NAME WHOSE LAKE LOAD FAILED IS NOT HELD FOR ROWS THAT DO NOT EXIST. The switch shows a short chart once
// nothing older is coming (prefetch.nothingOlder), and a failed lake load proved nothing, so such a name was held to the 4 s
// guard. Its prepare now asks for older rows (#4627): the lake's scroll read at its end, and then the server's window saying
// it is all there is (`window_complete`, docs/architecture/bar-contract.md), are the proof. Through the real store, network and prefetch. Synthetic prices.
//   N1 both say none: proved, and the prepare has reported
//   N2 CONTROL not proved: the lake's scroll read fails, or is empty without saying it is at its end; the server's window is
//      not said to be all there is, is still filling, fails, or holds older rows it would not join (another price basis)
//   N3 the proof goes with the entry's life, and with its oldest bar
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const CLOSE = OPEN + 390 * 60
const NOW = CLOSE + 2 * 3600
const bar = (t, k = 1) => { const i = Math.floor(t / 900) % 997; const o = (50 + ((i * 7) % 13) / 4) * k; return { t, o, h: o + 0.5 * k, l: o - 0.5 * k, c: o + 0.25 * k, v: 1000 + i } }
const day = (d, k) => Array.from({ length: 26 }, (_, i) => bar(OPEN - d * 86400 + i * 900, k))
const HELD = [...day(1), ...day(0)]                        // the whole of it: two days
const OLDEST = HELD[0].t

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers() })

const NONE = async () => ({ bars: [], exhausted: true })
/** `lakeScroll`: the lake's scroll read (its whole load always fails); `windowOf`: the server's older window */
function boot({ lakeScroll = NONE, windowOf = () => ({ bars: day(1), window_complete: true }) } = {}) {
  const asked = { lake: 0, server: 0 }
  const base = { ticker: 'THIN', tf: '15', contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:THIN:15:eth-clock', series_rev: 9000, history_rev: 1,
    verified_through: CLOSE, complete_through: CLOSE, tail_status: 'verified', developing: null }
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const older = /[?&]to=/.test(String(url))
    if (older) asked.server++
    const a = older ? windowOf() : { bars: HELD }
    setTimeout(() => (a instanceof Error ? reject(a) : resolve({ ...base, ...a })), 40)
  }))
  const olderBars = vi.fn(async (key, before, opts) => {
    if (before > NOW) throw new Error('the lake load failed')
    asked.lake++
    return lakeScroll(opts)
  })
  const store = createBarStore({
    request, device: null, history: { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  return { store, pf, asked, key: keyOf({ sym: 'THIN', tf: '15' }), proved: () => pf.nothingOlder('THIN', '15', { showExtended: false }) }
}
async function prepared(o) {
  const w = boot(o)
  let out = 'PENDING'
  expect(w.proved(), 'NON-VACUITY: before any answer').toBe(false)
  w.pf.prepareForDisplay('THIN', '15', { showExtended: false, need: 600 }).then((v) => { out = v })
  await vi.advanceTimersByTimeAsync(12000)
  expect(w.store.peek(w.key).bars.length, 'NON-VACUITY: a short series, all of it held').toBe(HELD.length)
  return { ...w, out: () => out }
}

describe('a thin name whose lake load failed', () => {
  it('N1 the lake\u0027s scroll read and the server\u0027s window both hold nothing older: proved', async () => {
    const w = await prepared()
    expect([w.asked.lake, w.asked.server], 'both were asked, once').toEqual([1, 1])
    expect(w.out()).toBe('current')
    expect(w.proved()).toBe(true)
  })
  for (const [why, o] of [
    ['the lake\u0027s scroll read fails', { lakeScroll: async () => { throw new Error('the lake') } }],
    ['the lake\u0027s scroll read is empty and does not say it is at its end', { lakeScroll: async () => ({ bars: [], exhausted: false }) }],
    ['the server\u0027s window does not say it is all there is', { windowOf: () => ({ bars: day(1) }) }],
    ['the server\u0027s window is empty, and does not say so either', { windowOf: () => ({ bars: [] }) }],
    ['the server\u0027s window is still filling', { windowOf: () => ({ bars: day(1), filling: true, window_complete: false }) }],
    ['the server\u0027s window fails', { windowOf: () => new Error('500') }],
    ['the server\u0027s window holds older rows, on another price basis', { windowOf: () => ({ bars: [...day(2, 0.5), ...day(1, 0.5)], window_complete: true }) }],
  ]) {
    it(`N2 CONTROL not proved: ${why}`, async () => {
      const w = await prepared(o)
      expect(w.asked.server, 'NON-VACUITY: the server was asked').toBeGreaterThan(0)
      expect(w.proved()).toBe(false)
    })
  }
  it('N3 the proof goes with the entry\u0027s life, and with its oldest bar', async () => {
    const w = await prepared()
    expect(w.proved(), 'NON-VACUITY').toBe(true)
    const snap = w.store.registry.getSnapshot(w.key)
    w.store.registry.dispatch(w.key, { type: 'invalidate', key: w.key })
    expect(w.proved()).toBe(false)
    const w2 = await prepared()
    expect(w2.proved(), 'NON-VACUITY').toBe(true)
    w2.store.registry.dispatch(w2.key, { type: 'scroll-back', key: w2.key, gen: w2.store.registry.getSnapshot(w2.key).gen, payload: { bars: [...day(2), ...day(1)] } })
    expect(w2.store.peek(w2.key).bars[0].t, 'NON-VACUITY: an older bar came after all').toBeLessThan(OLDEST)
    expect(w2.proved()).toBe(false)
    expect(snap.bars.length).toBe(HELD.length)
  })
})
