// (2026-12-09, typed intraday `prepare`) THE SWITCH'S OWN DEVICE READ RACES THE SERVER'S ANSWER (prefetch _deviceFirst).
// Production records, typed stage: `rest|held:rest|why=ext:ok` — the device held a copy that paints, the prepare's urgent
// device read landed after the hydrate's DEVICE_HYDRATE_WAIT_MS (8 ms), and the switch waited for the server (~100 ms).
// Through the real store and the real prefetch facade, a device whose read answers after DEVICE_MS and a server that
// answers only when the case releases it:
//   R1 a copy that covers the view lands first: the prepare reports on it, the server still unanswered
//   R2 the same copy SHORT of the view (and its series not proved whole): never reported on it; the answer decides
//   R3 control: an answer that lands before the device read: the answer's report, as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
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
const DEVICE_MS = 40

function answer() {
  return {
    ticker: 'NEWB', tf: '5', bars: [...YESTERDAY, ...session(OPEN, T(685))], contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: 'b1:NEWB:5:eth-clock', series_rev: 9000, history_rev: 1, verified_through: THROUGH, complete_through: T(690),
    tail_status: 'verified', developing: { ...bar(T(690), 24), rev: 9001 },
  }
}
function slowDevice(ms = DEVICE_MS) {
  const hit = { rows: DEVICE, through: THROUGH, savedAt: THROUGH * 1000, formingT: null }
  return {
    peek: vi.fn(() => null),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => resolve(s === 'NEWB' && t === '5' ? hit : null), ms))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(THROUGH * 1000) })
afterEach(() => { vi.useRealTimers() })

function boot(device) {
  let release = () => {}
  const request = vi.fn(() => new Promise((r) => { release = () => r(answer()) }))
  const store = createBarStore({
    request, device, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  return { store, pf, request, key: keyOf({ sym: 'NEWB', tf: '5' }), release: () => release() }
}
const track = (p) => { const s = { v: undefined, done: false }; p.then((v) => { s.v = v; s.done = true }); return s }

describe('the switch\'s own device read races the answer', () => {
  it('R1 a copy that covers the view lands first: the prepare reports on it, the server unanswered', async () => {
    const { store, pf, request, key } = boot(slowDevice())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 30)
    expect(request).toHaveBeenCalled()                               // the server was asked...
    expect(store.peek(key).restSeen, 'NON-VACUITY: ...and has not answered').toBe(false)
    expect(store.peek(key).bars.length, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(out.done, 'reported on the device copy').toBe(true)
    expect(['current', 'local']).toContain(out.v)
    store.dispose()
  })

  it('R2 the same copy SHORT of the view, its series not proved whole: the answer decides', async () => {
    const { store, pf, key, release } = boot(slowDevice())
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 200 }))
    await vi.advanceTimersByTimeAsync(DEVICE_MS + 60)
    expect(store.peek(key).bars.length, 'NON-VACUITY: the device copy is in').toBe(DEVICE.length)
    expect(out.done).toBe(false)
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    store.dispose()
  })

  it('R3 control: an answer that lands before the device read: the answer\'s report, as before', async () => {
    const { store, pf, key, release } = boot(slowDevice(500))
    const out = track(pf.prepareForDisplay('NEWB', '5', { showExtended: false, need: 90 }))
    await vi.advanceTimersByTimeAsync(20)
    release()
    await vi.advanceTimersByTimeAsync(30)
    expect(out.done).toBe(true)
    expect(store.peek(key).restSeen).toBe(true)
    store.dispose()
  })
})
