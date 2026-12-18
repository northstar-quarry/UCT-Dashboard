// THE MEM HALF KEEPS THE DEVICE'S KEY AS THE INDEXEDDB HALF DOES (persist `_hydrateMem` -> `_deviceAgain`, 2026-12-18). The
// slow-PC rig's daily-hold switches `pre=held:mem` waited 470-990 ms on the server with the device's current copy in the
// browser: a mem record read on a key the device's copy held joined its rows and named the entry 'mem' (trail
// `replaced:mem/-`), the device rule refused it from then on (`held:mem`) and the device was never asked again ('not-asked').
// Contract, through the real store and the real prefetch facade (a key the device copy holds, a saved record then read):
//   MK1 a saved copy on the device rows' basis: the device copy is applied again, the key is the device's, and the switch's
//       device rule paints it; the saved copy's deeper rows stay joined
//   MK2 CONTROL: a saved copy on ANOTHER price basis replaces the device rows (the reducer's rule): the join refuses the
//       device copy and the key stays the saved copy's (the IndexedDB half's own rule, persist.deviceTrailReplaced)
//   MK3 the IndexedDB half, unchanged: the same saved copy read from IndexedDB leaves the key the device's
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { META_VERSION } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const NOW = (OPEN + 2 * 3600 + 70) * 1000                  // 11:31:10 ET
const DAY = 86400
const bar = (t, i, k = 1) => { const o = Math.round((50 + ((i * 7) % 13) / 4) * 100) / 100 * k; return { t, o, h: o + 0.5 * k, l: o - 0.5 * k, c: o + 0.25 * k, v: 1000 + i } }
const session = (open, upto, k = 1) => { const out = []; for (let i = 0; i < 78 && open + i * 300 <= upto; i++) out.push(bar(open + i * 300, i, k)); return out }
// the device copy: yesterday + today 09:30 ... 11:25, complete through the end of the 11:30 minute
const DEVICE = [...session(OPEN - DAY, Infinity), ...session(OPEN, OPEN + 2 * 3600 - 300)]
const THROUGH = OPEN + 2 * 3600 + 60
// (`builtAt`: the pack's build, this morning, after the saved copy's history: reducer deviceBuiltSince, as on production)
const hit = { rows: DEVICE, n: DEVICE.length, through: THROUGH, savedAt: THROUGH * 1000, lastT: DEVICE.at(-1).t, wholeFrom: null, builtAt: (OPEN - 5 * 3600) * 1000 }
const KEY = keyOf({ sym: 'NEWB', tf: '5' })
// a server answer saved 10 minutes ago: deeper than the device copy (Sunday's rows are no session's), ending on its 11:20 bucket
const saved = (k) => {
  const rows = [...session(OPEN - 3 * DAY, Infinity, k), ...session(OPEN - 2 * DAY, Infinity, k), ...session(OPEN - DAY, Infinity, k), ...session(OPEN, OPEN + 2 * 3600 - 600, k)]
  return { bars: rows, savedAt: NOW - 600_000, meta: { v: META_VERSION, key: KEY, cacheKey: 'b1:NEWB:5:eth-clock', historyRev: (OPEN - 2 * DAY) * 1000, seriesRev: 9000 } }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** A store whose device holds NEWB 5m, and whose mem / IndexedDB record of it appears only once `show()` is called. */
function boot({ via = 'mem', k = 1 } = {}) {
  let rec = null
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device: { peek: vi.fn(() => hit), read: vi.fn(async () => hit) },
    io: {
      memPeekEntry: () => (via === 'mem' ? rec : null), memPutMonotonic: () => {},
      idbGet: async () => (via === 'idb' ? rec : null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {},
    },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }), show: () => { rec = saved(k) } }
}

describe('a saved copy read on a key the device copy holds', () => {
  it('MK1 (mem) the device copy is applied again: the key is the device\'s and the device rule paints it', async () => {
    const { store, pf, show } = boot({ via: 'mem' })
    store.registry.acquire(KEY)
    store.persist.hydrateMem(KEY)
    expect(store.peek(KEY).source, 'NON-VACUITY: the device copy holds the key first').toBe('device')
    show()
    store.persist.hydrateMem(KEY)                                      // a subscribe, a warm or a prepare reads the mem record
    await vi.advanceTimersByTimeAsync(5)
    const s = store.peek(KEY)
    expect(s.source).toBe('device')
    expect(pf.devicePaints('NEWB', '5', { showExtended: false })).toBe(true)
    expect(s.bars[0].t, 'the saved copy\'s deeper rows stay joined').toBeLessThan(DEVICE[0].t)
    expect(s.bars.at(-1).t).toBe(DEVICE.at(-1).t)
    store.dispose()
  })

  it('MK2 CONTROL: a saved copy on another price basis keeps the key (the join refuses the device copy)', async () => {
    const { store, pf, show } = boot({ via: 'mem', k: 2 })
    store.registry.acquire(KEY)
    store.persist.hydrateMem(KEY)
    expect(store.peek(KEY).source).toBe('device')
    show()
    store.persist.hydrateMem(KEY)
    await vi.advanceTimersByTimeAsync(5)
    expect(store.peek(KEY).source).not.toBe('device')
    expect(pf.devicePaints('NEWB', '5', { showExtended: false })).toBe(false)
    store.dispose()
  })

  it('MK3 (IndexedDB) the same saved copy leaves the key the device\'s, as before', async () => {
    const { store, pf, show } = boot({ via: 'idb' })
    store.registry.acquire(KEY)
    store.persist.hydrateMem(KEY)
    expect(store.peek(KEY).source).toBe('device')
    show()
    await store.persist.hydrate(KEY, { urgent: true })
    await vi.advanceTimersByTimeAsync(5)
    expect(store.peek(KEY).source).toBe('device')
    expect(pf.devicePaints('NEWB', '5', { showExtended: false })).toBe(true)
    store.dispose()
  })
})
