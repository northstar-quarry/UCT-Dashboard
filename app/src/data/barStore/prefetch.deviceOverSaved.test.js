// THE WHOLE-FEED LEDGER'S BIGGEST MISS BUCKET, "LOCAL COPY HELD" (2026-12-09, 29 records:
// `LATE MWG 60 idb... 5 commit+92ms rest/ext:ok pre=held:idb gate=route:prepare`). A saved server answer from earlier in
// the day held the key; it was behind the clock, so it did not paint, and it shut the device read out (persist
// `_deviceMay`: a stamped copy, or one with its own forming bar), so the switch waited for the server with a good device
// copy in the browser. Through the real store (registry + reducer + persist) and the real prefetch, a fake device source
// and a server that never answers. Fri 2026-11-20, mid-session, 5m.
//
//   V1 the member's own ask (the switch's prepare) reads the device for a saved copy behind the clock, the copy joins it
//      under the existing rules, and the prepare reports on that ONE entry: painted from the device, no server answer
//   V1b ...bounded: a slow device read never holds the switch's request back (SAVED_DEVICE_WAIT_MS)
//   V1c a lake / pack copy (no claim) is not this rule's: every read already may join it
//   V2 a saved copy holding its OWN forming bar (as old as its save) is replaced where the device holds that bucket CLOSED:
//      the device's complete bucket stands, never the saved partial one
//   V2b ...and is refused where the device does not hold it closed (the device's own forming bar is that bucket)
// The refusals (every one leaves the saved copy exactly as it was):
//   V3a on another price basis (a split between the two): never joined
//   V3b a key a chart already shows: never joined (it would be a second paint over the first)
//   V3c a warm read (not the member's own ask): no device read at all
//   V3d a saved copy that is NOT behind the clock: not this rule's
//   V3e a device copy that is not fresh: never joined
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
// November: 09:30 ET = 14:30 UTC
const etOpen = (iso) => dayUnix(iso) + 14 * 3600 + 30 * 60
const et = (iso, hh, mm) => etOpen(iso) + ((hh - 9) * 60 + (mm - 30)) * 60
const pxI = (t, k = 1) => { const i = (t / 300) % 23; const o = (50 + i / 4) * k; return { o, h: o + 0.5 * k, l: o - 0.5 * k, c: o + 0.25 * k, v: 1000 + i } }
/** The first `n` regular-session 5m buckets of `iso` (default: the whole session), prices x `k`. */
function rth(iso, n = 78, k = 1) {
  const out = []
  for (let i = 0; i < n; i++) { const t = etOpen(iso) + i * 300; out.push({ t, ...pxI(t, k) }) }
  return out
}

/** The device source: `read` answers after `delayMs` (and `peek` from then on). `formingT`: the copy names its last row
 *  the bucket in progress (deviceStore/source.js). */
function fakeDevice(rows, { through, delayMs = 20, formingT = null } = {}) {
  let cached = false
  const hit = () => ({ rows, through, savedAt: through * 1000, ...(formingT != null ? { formingT } : {}) })
  return {
    peek: vi.fn((s, t) => (cached && s === 'NEWB' && t === '5' ? hit() : null)),
    read: vi.fn((s, t) => new Promise((resolve) => setTimeout(() => {
      if (s !== 'NEWB' || t !== '5') { resolve(null); return }
      cached = true
      resolve(hit())
    }, delayMs))),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function boot(device) {
  const request = vi.fn(() => new Promise(() => {}))    // the server never answers: only local copies decide
  const io = {
    idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {},
  }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const key = keyOf({ sym: 'NEWB', tf: '5' })
  return { store, request, key, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** A saved SERVER answer, as an earlier visit's hydrate put it in the store (stamped: its identity and history). */
function saved(store, key, bars, savedAtMs) {
  store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: {
    sym: 'NEWB', bars, cache_key: 'b1:NEWB:5:rth', history_rev: 3, series_rev: 9000, saved_at: savedAtMs } })
}
/** The prepare's report once it settles, or 'pending' after `ms`. */
async function reportWithin(p, ms) {
  let out = 'pending'
  p.then((r) => { out = r })
  await vi.advanceTimersByTimeAsync(ms)
  return out
}

describe('a saved answer behind the clock and a fresh device copy (Fri 11:01:30 ET, 5m)', () => {
  const NOW = Date.UTC(2026, 10, 20, 16, 1, 30)
  const SAVED = [...rth(THU), ...rth(FRI, 6)]                  // saved at 10:00: through the 09:55 bucket
  const DEV = [...rth(THU), ...rth(FRI, 18)]                   // the device: through the 10:55 bucket, fresh
  const THROUGH = Math.floor(NOW / 1000) - 30

  it('V1 the switch reads the device, the copy joins the saved one, and the prepare paints that one entry', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH })
    const { store, pf, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    expect(store.peek(key).source).toBe('idb')
    expect(store.persist.savedBehind(key)).toBe(true)
    expect(pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: false, reason: 'held:idb' })
    const ctl = new AbortController()
    const out = await reportWithin(pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }), 200)
    expect(out).toBe('current')
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.restSeen).toBe(false)
    expect(s.cacheKey).toBe('b1:NEWB:5:rth')                    // the saved identity stays
    expect(s.bars.length).toBe(78 + 18)
    expect(s.bars[0].t).toBe(etOpen(THU))
    expect(s.bars.at(-1)).toMatchObject({ t: et(FRI, 10, 55), ...pxI(et(FRI, 10, 55)) })
    expect(pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: true, held: 'device' })
    expect(device.read).toHaveBeenCalled()
    ctl.abort()
    store.dispose()
  })

  it("V1b a device read slower than the bound never holds the switch's own request back; it still joins when it lands", async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH, delayMs: 200 })
    const { store, pf, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    const ctl = new AbortController()
    const out = await reportWithin(pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }), 60)
    expect(out).toBe('pending')
    expect(store.network.inflight(key)).toBe(1)                // the request left at the bound, not after the read
    await vi.advanceTimersByTimeAsync(200)
    expect(store.peek(key).source).toBe('device')               // the read landed: joined, before any answer
    ctl.abort()
    store.dispose()
  })

  it("V1c a lake or pack copy (no claim) is not this rule's: every read already may join it", async () => {
    vi.setSystemTime(NOW)
    const { store, key } = boot(fakeDevice(DEV, { through: THROUGH }))
    store.registry.dispatch(key, { type: ACTION.LAKE_HIT, key, payload: { sym: 'NEWB', bars: SAVED } })
    expect(store.peek(key).source).toBe('lake')
    expect(store.persist.savedBehind(key)).toBe(false)
    store.dispose()
  })

  it('V3a on another price basis (a split since the save): never joined, the saved copy stays as it was', async () => {
    vi.setSystemTime(NOW)
    const { store, pf, key } = boot(fakeDevice(DEV, { through: THROUGH }))
    const SPLIT = [...rth(THU, 78, 2), ...rth(FRI, 6, 2)]
    saved(store, key, SPLIT, et(FRI, 10, 0) * 1000)
    const before = store.peek(key)
    const ctl = new AbortController()
    const out = await reportWithin(pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }), 200)
    expect(out).toBe('pending')                                 // the server's answer decides, as before
    expect(store.peek(key).source).toBe('idb')
    expect(store.peek(key).bars).toBe(before.bars)
    ctl.abort()
    store.dispose()
  })

  it('V3b a key a chart already shows: never joined, the saved copy stays its own', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH })
    const { store, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    expect(store.persist.savedBehind(key)).toBe(true)
    const off = store.subscribe(key, () => {})
    expect(store.persist.savedBehind(key)).toBe(false)
    const read = store.persist.refreshDevice(key, { urgent: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(store.peek(key).source).toBe('idb')
    expect(store.peek(key).bars.at(-1).t).toBe(et(FRI, 9, 55))
    off()
    store.dispose()
  })

  it('V3c a warm read (not the member\'s own ask) reads nothing', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH })
    const { store, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    expect(await store.persist.refreshDevice(key)).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(device.read).not.toHaveBeenCalled()
    expect(store.peek(key).source).toBe('idb')
    store.dispose()
  })

  it('V3d a saved copy that is not behind the clock is not this rule\'s', async () => {
    vi.setSystemTime(NOW)
    const { store, key } = boot(fakeDevice(DEV, { through: THROUGH }))
    saved(store, key, [...rth(THU), ...rth(FRI, 18)], et(FRI, 11, 0) * 1000)
    expect(store.persist.savedBehind(key)).toBe(false)
    store.dispose()
  })

  it('V3e a device copy that is not fresh never joins', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH - 600 })
    const { store, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    const read = store.persist.refreshDevice(key, { urgent: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(device.read).toHaveBeenCalled()                      // the read went (the member's ask)...
    expect(store.peek(key).source).toBe('idb')                  // ...and the copy was refused
    store.dispose()
  })
})

describe('a saved answer holding its own forming bar (saved at 10:02 ET inside the 10:00 bucket, 5m)', () => {
  const SAVED_AT = Date.UTC(2026, 10, 20, 15, 2, 0)             // Fri 10:02 ET
  const SAVED = [...rth(THU), ...rth(FRI, 7)]                  // its last row: the 10:00 bucket as it stood at 10:02
  SAVED[SAVED.length - 1] = { ...SAVED[SAVED.length - 1], h: SAVED[SAVED.length - 1].o + 0.1, c: SAVED[SAVED.length - 1].o, v: 7 }
  const T10 = et(FRI, 10, 0)

  it('V2 the device holds that bucket CLOSED: its complete bucket replaces the saved partial one', async () => {
    vi.setSystemTime(SAVED_AT)
    const NOW = Date.UTC(2026, 10, 20, 15, 6, 30)               // 10:06:30 ET: the 10:00 bucket has ended
    const DEV = [...rth(THU), ...rth(FRI, 8)]                  // the device: 10:00 closed, 10:05 forming
    const device = fakeDevice(DEV, { through: Math.floor(NOW / 1000) - 30, formingT: et(FRI, 10, 5) })
    const { store, pf, key } = boot(device)
    saved(store, key, SAVED, SAVED_AT)
    expect(store.peek(key).developing?.t).toBe(T10)             // the saved partial bar, filed forming at its save
    vi.setSystemTime(NOW)
    expect(store.persist.savedBehind(key)).toBe(true)
    const ctl = new AbortController()
    const out = await reportWithin(pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }), 200)
    expect(out).toBe('current')
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars.find((b) => b.t === T10)).toMatchObject(pxI(T10))   // the device's complete 10:00 bucket
    expect(s.developing?.t).toBe(et(FRI, 10, 5))                // the device's forming bar
    ctl.abort()
    store.dispose()
  })

  it('V2b ...but where the device does not hold it closed (its forming bar IS that bucket), refused', async () => {
    vi.setSystemTime(SAVED_AT)
    const NOW = Date.UTC(2026, 10, 20, 15, 5, 20)               // 10:05:20 ET
    const DEV = [...rth(THU), ...rth(FRI, 7)]                  // the device: 10:00 still forming by its own word
    const device = fakeDevice(DEV, { through: Math.floor(NOW / 1000) - 60, formingT: T10 })
    const { store, key } = boot(device)
    saved(store, key, SAVED, SAVED_AT)
    vi.setSystemTime(NOW)
    expect(store.persist.savedBehind(key)).toBe(true)
    const read = store.persist.refreshDevice(key, { urgent: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(device.read).toHaveBeenCalled()
    const s = store.peek(key)
    expect(s.source).toBe('idb')
    expect(s.developing).toMatchObject({ t: T10, v: 7 })        // the saved bar, untouched
    store.dispose()
  })
})
