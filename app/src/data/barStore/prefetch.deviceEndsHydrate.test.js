// THE SWITCH'S OWN DEVICE READ ENDS THE CACHE WAIT TOO (prefetch _prepareForDisplay, 2026-12-18). The slow-PC rig: a third of
// the clicks over 300 ms sat on the prepare's first wait (`wait=hydrate:40-870`) with the switch's own device read already
// answered: its copy in the entry, the saved copy's IndexedDB read still out, and HYDRATE_WAIT_MS's timer queued behind the
// page's tasks. Through the real store and the real prefetch facade, a device that answers in DEVICE_MS and an IndexedDB whose
// read answers only after IDB_MS (a busy database), the server unanswered:
//   DH1 a device copy that covers the view: the prepare reports on it before HYDRATE_WAIT_MS, the saved read still out
//   DH2 the same copy SHORT of the view (its series not proved whole): never reported on it (the answer decides, as ever)
//   DH3 the saved copy landing after that report changes none of the rows the view draws, and the key stays the device's
//   DH4 a device copy the rule REFUSES (behind the session): the wait is the bound's, as before (nothing reported early)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, HYDRATE_WAIT_MS } from './prefetch'
import { keyOf } from './types'
import { META_VERSION } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000        // Wed 2026-11-18 09:30 ET
const DAY = 86400
const T = (etMin) => OPEN + (etMin - 570) * 60
const bar = (t, i) => { const o = Math.round((50 + ((i * 7) % 13) / 4) * 100) / 100; return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
const session = (open, upto) => { const out = []; for (let i = 0; i < 78 && open + i * 300 <= upto; i++) out.push(bar(open + i * 300, i)); return out }
const YESTERDAY = session(OPEN - DAY, Infinity)
/** the device copy at 11:31: yesterday's session + today's to the 11:25 bucket, all complete (102 rows) */
const DEVICE = [...YESTERDAY, ...session(OPEN, T(685))]
const THROUGH = T(691)
const DEVICE_MS = 5
const IDB_MS = 300
const KEY = keyOf({ sym: 'NEWB', tf: '5' })

/** the saved copy IndexedDB holds: the server's answer of 11:21, deeper (two sessions back), on the device rows' values */
const SAVED = {
  bars: [...session(OPEN - 2 * DAY, Infinity), ...YESTERDAY, ...session(OPEN, T(680))], savedAt: (T(681)) * 1000,
  meta: { v: META_VERSION, key: KEY, cacheKey: 'b1:NEWB:5:eth-clock', historyRev: (OPEN - 3 * DAY) * 1000, seriesRev: 8000 },
}
function device({ ms = DEVICE_MS, through = THROUGH, rows = DEVICE } = {}) {
  const hit = { rows, through, savedAt: through * 1000, formingT: null, builtAt: (OPEN - 5 * 3600) * 1000 }
  return {
    peek: vi.fn(() => null),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => resolve(s === 'NEWB' && t === '5' ? hit : null), ms))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(THROUGH * 1000) })
afterEach(() => { vi.useRealTimers() })

function boot(dev, { saved = null } = {}) {
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, device: dev, history: null,
    io: { idbGet: () => new Promise((r) => setTimeout(() => r(saved), IDB_MS)), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { store, request, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
const track = (p) => { const s = { v: undefined, done: false }; p.then((v) => { s.v = v; s.done = true }); return s }
const EARLY = Math.floor(HYDRATE_WAIT_MS / 2)

describe('the switch\'s own device read ends the cache wait', () => {
  it('DH1 a copy that covers the view: reported on it before the cache wait\'s bound, the saved read still out', async () => {
    const { store, pf } = boot(device())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(EARLY)
    expect(store.peek(KEY).source, 'NON-VACUITY: the device copy is in').toBe('device')
    expect(store.peek(KEY).restSeen).toBe(false)
    expect(out.done, `reported by ${EARLY} ms`).toBe(true)
    expect(['current', 'local']).toContain(out.v)
    store.dispose()
  })

  it('DH2 the same copy SHORT of the view: not reported on it', async () => {
    const { store, pf } = boot(device())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 200 }))
    await vi.advanceTimersByTimeAsync(IDB_MS + 50)
    expect(store.peek(KEY).bars.length, 'NON-VACUITY: the device copy is in').toBeGreaterThanOrEqual(DEVICE.length)
    expect(out.done).toBe(false)
    store.dispose()
  })

  it('DH3 the saved copy landing after the report changes no row the view draws; the key stays the device\'s', async () => {
    const { store, pf } = boot(device(), { saved: SAVED })
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(EARLY)
    expect(out.done, 'NON-VACUITY: reported before the saved copy').toBe(true)
    const view = (s) => s.bars.slice(-90).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
    const at = view(store.peek(KEY))
    await vi.advanceTimersByTimeAsync(IDB_MS + 50)
    const s = store.peek(KEY)
    expect(s.bars[0].t, 'NON-VACUITY: the saved copy joined (its deeper rows)').toBeLessThan(DEVICE[0].t)
    expect(view(s)).toEqual(at)
    expect(s.source).toBe('device')
    store.dispose()
  })

  it('DH4 a copy the device rule refuses (behind the session): nothing reported before the bound', async () => {
    const { store, pf } = boot(device({ rows: YESTERDAY, through: YESTERDAY.at(-1).t + 300 }))
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 70 }))
    await vi.advanceTimersByTimeAsync(EARLY)
    expect(store.peek(KEY)?.bars?.length ?? 0, 'NON-VACUITY: the device copy is in').toBe(YESTERDAY.length)
    expect(out.done).toBe(false)
    store.dispose()
  })
})
