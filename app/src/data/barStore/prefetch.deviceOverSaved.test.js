// THE WHOLE-FEED LEDGER'S BIGGEST MISS BUCKET, "LOCAL COPY HELD" (2026-12-09, 29 records:
// `LATE MWG 60 idb... 5 commit+92ms rest/ext:ok pre=held:idb gate=route:prepare`). A saved server answer from earlier in
// the day held the key; it was behind the clock, so it did not paint, and it shut the device read out (persist
// `_deviceMay`: a stamped copy, or one with its own forming bar), so the switch waited for the server with a good device
// copy in the browser. Through the real store (registry + reducer + persist) and the real prefetch, a fake device source
// and a server that never answers. Fri 2026-11-20, 5m.
//
//   V1 in session, the switch's prepare finds the saved copy behind (the handoff's `_behindClock`), asks the device, the
//      copy joins under the existing rules, and the prepare reports on that ONE entry: painted from the device
//   V1b the device read RACES the switch's own request, never holds it: a slow read lets the request leave at once, and
//      still wins when it lands before the answer
//   V2 a saved copy holding its OWN forming bar (as old as its save) is replaced where the device holds that bucket CLOSED
//   V2b ...and is refused where the device does not hold it closed (the device's own forming bar is that bucket)
//   V4 OFF HOURS (Friday evening, Saturday, Monday pre-market): a saved copy complete through the close is not behind
//      on the session grid: it paints at once, as before, and nothing asks the device for it
//   V5 ONE DEVICE READ PER PREPARE (#4402 + #4419 folded, prefetch `_deviceRead`): the saved copy behind the clock (the
//      vouched read), a held device copy (the hydrate's own read), and a saved copy that is not behind (the plain urgent
//      one) each make exactly ONE persist.refreshDevice call, and the race judges that read's landing
//   V6 the switch's own LOOK (peekDisplayable) asks too: a device copy the page read lately joins in the look itself
//   V7 IN MARKET HOURS A COPY BEHIND THE SESSION CLOCK NEVER PAINTS: a device copy fresh by its 120 s rule that stops before
//      the current bucket's start may join the saved copy, and neither the look nor the prepare shows it
// The refusals (every one leaves the saved copy exactly as it was):
//   V3a on another price basis (a split between the two): never joined
//   V3b a key a chart already shows: no read; and one a chart subscribes to while the read is out: never joined
//   V3c the member's ask that does not say the copy is behind, and a warm read: no read at all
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
// the switch's ask over a held copy behind the clock (prefetch `_deviceOver`: persist.refreshDevice `over`)
const BEHIND = Object.freeze({ urgent: true, over: Object.freeze({ behind: () => true, paints: () => true }) })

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
/** The switch's prepare, left running: `out()` its report so far ('pending' until it settles); `ctl` ends it. */
function prepare(pf) {
  const ctl = new AbortController()
  let out = 'pending'
  pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }).then((r) => { out = r })
  return { ctl, out: () => out }
}

describe('a saved answer behind the clock and a fresh device copy (Fri 11:01:30 ET, in session, 5m)', () => {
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
    expect(pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: false, reason: 'held:idb' })
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(40)
    expect(run.out()).toBe('current')
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.restSeen).toBe(false)
    expect(s.cacheKey).toBe('b1:NEWB:5:rth')                    // the saved identity stays
    expect(s.bars.length).toBe(78 + 18)
    expect(s.bars[0].t).toBe(etOpen(THU))
    expect(s.bars.at(-1)).toMatchObject({ t: et(FRI, 10, 55), ...pxI(et(FRI, 10, 55)) })
    expect(pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: true, held: 'device' })
    run.ctl.abort()
    store.dispose()
  })

  it("V1b the device read races the switch's own request: a slow read lets it leave at once, and wins when it lands first", async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH, delayMs: 200 })
    const { store, pf, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(5)
    expect(store.network.inflight(key)).toBe(1)                // the request left at once, not after the read
    expect(run.out()).toBe('pending')
    await vi.advanceTimersByTimeAsync(200)
    expect(run.out()).toBe('current')                           // the device copy landed before any answer
    expect(store.peek(key).source).toBe('device')
    run.ctl.abort()
    store.dispose()
  })

  it('V5a the vouched read is the prepare\'s ONE device read; V5b a held device copy\'s is the hydrate\'s, and no second', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH })
    const { store, pf, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    const asks = vi.spyOn(store.persist, 'refreshDevice')
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(40)
    expect(run.out(), 'NON-VACUITY: the device copy won').toBe('current')
    expect(asks.mock.calls).toEqual([[key, { urgent: true, over: { behind: expect.any(Function), paints: expect.any(Function) } }]])
    run.ctl.abort()
    // V5b: the key now holds the DEVICE copy (no server answer): the next prepare's hydrate re-reads it, and that is all
    expect(store.peek(key).source, 'NON-VACUITY: a held device copy').toBe('device')
    asks.mockClear()
    const again = prepare(pf)
    await vi.advanceTimersByTimeAsync(40)
    expect(again.out()).toBe('current')
    expect(asks.mock.calls).toEqual([[key, { urgent: true }]])
    again.ctl.abort()
    store.dispose()
  })

  it('V3a on another price basis (a split since the save): never joined, the saved copy stays as it was', async () => {
    vi.setSystemTime(NOW)
    const { store, pf, key } = boot(fakeDevice(DEV, { through: THROUGH }))
    saved(store, key, [...rth(THU, 78, 2), ...rth(FRI, 6, 2)], et(FRI, 10, 0) * 1000)
    const before = store.peek(key)
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(200)
    expect(run.out()).toBe('pending')                           // the server's answer decides, as before
    expect(store.peek(key).source).toBe('idb')
    expect(store.peek(key).bars).toBe(before.bars)
    run.ctl.abort()
    store.dispose()
  })

  it('V3b a key a chart shows reads nothing; one a chart subscribes to while the read is out is never joined', async () => {
    vi.setSystemTime(NOW)
    const a = boot(fakeDevice(DEV, { through: THROUGH }))
    saved(a.store, a.key, SAVED, et(FRI, 10, 0) * 1000)
    const offA = a.store.subscribe(a.key, () => {})
    expect(await a.store.persist.refreshDevice(a.key, BEHIND)).toBe(false)
    expect(a.store.peek(a.key).source).toBe('idb')
    offA()
    a.store.dispose()
    // the read starts with no chart on the key; a chart subscribes before it lands: its first paint stays the only one
    const device = fakeDevice(DEV, { through: THROUGH })
    const b = boot(device)
    saved(b.store, b.key, SAVED, et(FRI, 10, 0) * 1000)
    const read = b.store.persist.refreshDevice(b.key, BEHIND)
    await Promise.resolve()
    expect(device.read).toHaveBeenCalled()
    const offB = b.store.subscribe(b.key, () => {})
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(b.store.peek(b.key).source).toBe('idb')
    expect(b.store.peek(b.key).bars.at(-1).t).toBe(et(FRI, 9, 55))
    offB()
    b.store.dispose()
  })

  it("V3c the member's ask that does not say the copy is behind, and a warm read, read nothing", async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH })
    const { store, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    expect(await store.persist.refreshDevice(key, { urgent: true })).toBe(false)
    expect(await store.persist.refreshDevice(key, { over: BEHIND.over })).toBe(false)
    expect(await store.persist.refreshDevice(key)).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(device.read).not.toHaveBeenCalled()
    expect(store.peek(key).source).toBe('idb')
    store.dispose()
  })

  it('V3e a device copy that is not fresh never joins', async () => {
    vi.setSystemTime(NOW)
    const device = fakeDevice(DEV, { through: THROUGH - 600 })
    const { store, key } = boot(device)
    saved(store, key, SAVED, et(FRI, 10, 0) * 1000)
    const read = store.persist.refreshDevice(key, BEHIND)
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(device.read).toHaveBeenCalled()                      // the read went (the member's ask)...
    expect(store.peek(key).source).toBe('idb')                  // ...and the copy was refused
    store.dispose()
  })
})

describe('the switch\'s look, and a device copy behind the session clock', () => {
  it('V6 a device copy the page read lately joins in the look itself: shown in the press\'s own task', async () => {
    const NOW = Date.UTC(2026, 10, 20, 16, 1, 30)              // Fri 11:01:30 ET
    vi.setSystemTime(NOW)
    const device = fakeDevice([...rth(THU), ...rth(FRI, 18)], { through: Math.floor(NOW / 1000) - 30 })
    const { store, pf, key } = boot(device)
    saved(store, key, [...rth(THU), ...rth(FRI, 6)], et(FRI, 10, 0) * 1000)
    device.read('NEWB', '5')                                    // (the key press's own prime read it into the page)
    await vi.advanceTimersByTimeAsync(40)
    device.read.mockClear()
    expect(store.peek(key).source, 'NON-VACUITY: the saved copy still holds the key').toBe('idb')
    expect(pf.peekDisplayable('NEWB', '5', { showExtended: false })).toBe(true)
    expect(store.peek(key).source).toBe('device')
    expect(device.read).not.toHaveBeenCalled()
    store.dispose()
  })

  it('V7 in session, a device copy that stops before the current bucket\'s start never paints (CONTROL: V1)', async () => {
    const NOW = Date.UTC(2026, 10, 20, 16, 0, 40)              // Fri 11:00:40 ET: the 11:00 bucket just opened
    vi.setSystemTime(NOW)
    const THROUGH = et(FRI, 10, 59)                             // 100 s old: fresh by the 120 s rule, short of 11:00
    const device = fakeDevice([...rth(THU), ...rth(FRI, 18)], { through: THROUGH, formingT: et(FRI, 10, 55) })
    const { store, pf, key } = boot(device)
    saved(store, key, [...rth(THU), ...rth(FRI, 6)], et(FRI, 10, 0) * 1000)
    const look = () => pf.peekDisplayable('NEWB', '5', { showExtended: false })
    expect(look()).toBe(false)
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(200)
    expect(device.read, 'NON-VACUITY: the copy was read').toHaveBeenCalled()
    expect(store.peek(key).deviceRows, 'NON-VACUITY: the copy joined').toBe(true)
    expect(run.out()).toBe('pending')                           // the server's answer decides
    expect(look()).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)                     // (past the roll hold: a copy behind is never waved through)
    expect(run.out()).toBe('pending')
    expect(look()).toBe(false)
    run.ctl.abort()
    store.dispose()
  })
})

describe('off hours: a saved answer complete through the close is not behind (the session grid)', () => {
  const SAVED = [...rth(THU), ...rth(FRI)]                     // through Friday's 15:55 bucket
  const DEV = [...rth(THU), ...rth(FRI)]
  for (const [name, at] of [
    ['Friday evening 20:30 ET', Date.UTC(2026, 10, 21, 1, 30)],
    ['Saturday 15:50 ET', Date.UTC(2026, 10, 21, 20, 50)],
    ['Monday pre-market 08:00 ET', Date.UTC(2026, 10, 23, 13, 0)],
  ]) {
    it(`V4 ${name}: it paints at once, as before, and nothing asks the device for it`, async () => {
      vi.setSystemTime(at)
      const device = fakeDevice(DEV, { through: dayUnix(FRI) + 86400, delayMs: 200 })
      const { store, pf, key } = boot(device)
      saved(store, key, SAVED, et(FRI, 16, 5) * 1000)
      const asks = vi.spyOn(store.persist, 'refreshDevice')
      const run = prepare(pf)
      await vi.advanceTimersByTimeAsync(1)
      expect(run.out()).toBe('current')
      expect(device.read).not.toHaveBeenCalled()
      expect(asks.mock.calls, 'V5c one plain urgent ask, not vouched').toEqual([[key, { urgent: true }]])
      expect(store.peek(key).source).toBe('idb')
      run.ctl.abort()
      store.dispose()
    })
  }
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
    const run = prepare(pf)
    await vi.advanceTimersByTimeAsync(40)
    expect(run.out()).toBe('current')
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars.find((b) => b.t === T10)).toMatchObject(pxI(T10))   // the device's complete 10:00 bucket
    expect(s.developing?.t).toBe(et(FRI, 10, 5))                // the device's forming bar
    run.ctl.abort()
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
    const read = store.persist.refreshDevice(key, BEHIND)
    await vi.advanceTimersByTimeAsync(50)
    expect(await read).toBe(false)
    expect(device.read).toHaveBeenCalled()
    const s = store.peek(key)
    expect(s.source).toBe('idb')
    expect(s.developing).toMatchObject({ t: T10, v: 7 })        // the saved bar, untouched
    store.dispose()
  })
})
