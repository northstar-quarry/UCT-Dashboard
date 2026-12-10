// A SYMBOL THE NIGHTLY BUILD PROVED HAS NO INTRADAY BARS SAYS "NO DATA" AT ONCE (2026-12-06). Synthetic symbols only.
// Through the real store (registry + reducer + persist + network) and the real prefetch facade, with a fake device source
// that answers `absent(sym, tf)` as deviceStore/source.js does. The contract:
//   SA1 the switch's own look (prefetch.noDataNow) finds the note in the SAME synchronous call, with no request: the entry
//       is unavailable, provisional, and not a server answer; it is not "displayable"
//   SA2 the chart's own subscription STILL asks the server, at once; rows replace the claim
//   SA3 the server's own no_data confirms it: a server answer now, with the server's reason
//   SA4 a failed request (warming) leaves the note as it is, and the request is retried
//   SA5 the claim is never written to the caches
//   SA6 a warm's ask is not satisfied by the claim: the server is asked, and a failed ask starts no cooldown
//   SA7 FAIL CLOSED: a source without the read, a source that says no, a source that throws, a key the device does not
//       serve (the extended 60m grid, W, a window), a page that saw a kill, an entry that holds rows: no claim
//   SA8 a list that reaches the page AFTER the entry was made is found by the next look (noDataNow, refreshDevice)
//   SA9 noDataNow is the entry's status: true for the server's own no_data too, false for rows and for nothing known
//   SA10 an entry the server has ANSWERED is never put to the list, even one whose answer held nothing (persist
//        `_deviceMay`, the rule of every device read: the device has no word once the server spoke)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, STATUS } from './types'
import { ERROR_RETRY_MS } from './network'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear, memPeekEntry, memPutMonotonic as realMemPut } from '../../utils/barsMemCache'
import { noteDeviceStoreStopped, __resetChartSpeedForTests } from '../../lib/chartSpeed'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once): this file states the off half too.
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 2026-11-10 09:30 ET
const AFTER_CLOSE = (OPEN + 7.5 * 3600) * 1000          // 17:00 ET
const SYM = 'NOBARS'
const rows = (n = 12) => Array.from({ length: n }, (_, i) => ({ t: OPEN + (78 - n + i) * 300, o: 10, h: 10.5, l: 9.5, c: 10.25, v: 100 + i }))
const answer = () => ({
  ticker: SYM, tf: '5', bars: rows(), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:5:eth-clock`,
  series_rev: 9000, history_rev: 1, verified_through: OPEN + 390 * 60, complete_through: OPEN + 390 * 60,
  tail_status: 'verified', developing: null,
})
const NO_DATA = { ticker: SYM, tf: '5', bars: [], no_data: true, reason: 'no_provider_data' }

/** A device source holding no pack row for anything; `absent`: what its list says (a function of (sym, tf), or absent). */
function fakeDevice(absent) {
  return {
    peek: vi.fn(() => null),
    read: vi.fn(async () => null),
    ...(absent === undefined ? {} : { absent: vi.fn(absent) }),
  }
}
const listed = (s, t) => s === SYM && ['5', '15', '30', '60'].includes(t)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); __resetChartSpeedForTests(); vi.useFakeTimers(); vi.setSystemTime(AFTER_CLOSE) })
afterEach(() => { vi.useRealTimers(); __resetChartSpeedForTests() })

function boot({ device, request = vi.fn(() => new Promise(() => {})) } = {}) {
  const idbPutMonotonic = vi.fn(async () => {})
  const memPutMonotonic = vi.fn(() => {})
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic, memPutMonotonic }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, io, request, pf: createPrefetch({ store, tickerMeta: () => {} }), key: keyOf({ sym: SYM, tf: '5' }) }
}

describe('the provisional no-data state in the BarStore', () => {
  it('SA1 the switch finds the note in the same call, with no request; it is not a server answer', () => {
    const device = fakeDevice(listed)
    const { store, pf, key, request } = boot({ device })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const s = store.peek(key)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.error).toBe('no_data')
    expect(s.noDataReason).toBe('no_provider_data')
    expect(s.absentProvisional).toBe(true)
    expect(s.restSeen).toBe(false)
    expect(device.absent).toHaveBeenCalledWith(SYM, '5')
    expect(request, 'the look itself asks nothing').not.toHaveBeenCalled()
    expect(pf.peekDisplayable(SYM, '5'), 'there are no rows to paint').toBe(false)
    store.dispose()
  })

  it("SA2 the chart's own subscription still asks the server at once; rows replace the claim", async () => {
    let release
    const request = vi.fn(() => new Promise((r) => { release = () => r(answer()) }))
    const { store, pf, key } = boot({ device: fakeDevice(listed), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(request, 'the request left although the entry already says no data').toHaveBeenCalledTimes(1)
    expect(String(request.mock.calls[0][0])).toContain(SYM)
    expect(store.getSnapshot(key).status, 'still the note while the server is asked').toBe(STATUS.UNAVAILABLE)
    release()
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(s.restSeen).toBe(true)
    expect(s.bars.length).toBe(rows().length)
    expect(s.error).toBeNull()
    expect(s.absentProvisional).toBe(false)
    expect(s.noDataReason ?? null).toBeNull()
    expect(s.status).not.toBe(STATUS.UNAVAILABLE)
    expect(pf.noDataNow(SYM, '5')).toBe(false)
    off()
    store.dispose()
  })

  it("SA3 the server's own no_data confirms it, with the server's reason", async () => {
    const request = vi.fn(async () => ({ ...NO_DATA, reason: 'not_found' }))
    const { store, pf, key } = boot({ device: fakeDevice(listed), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(request).toHaveBeenCalledTimes(1)
    expect(s.restSeen, "the server's word now").toBe(true)
    expect(s.absentProvisional).toBe(false)
    expect(s.noDataReason).toBe('not_found')
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    off()
    store.dispose()
  })

  it('SA4 a failed request leaves the note as it is, and the request is retried', async () => {
    const request = vi.fn(async () => ({ error: 'warming' }))
    const { store, pf, key } = boot({ device: fakeDevice(listed), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const held = store.peek(key)
    const seen = []
    const off = store.subscribe(key, () => { seen.push(store.getSnapshot(key)) })
    await vi.advanceTimersByTimeAsync(20)
    expect(request).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot(key), 'the same snapshot: nothing flickered').toBe(held)
    expect(seen.filter((x) => x !== held)).toEqual([])
    await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS * 4)
    expect(request.mock.calls.length, 'the request is retried').toBeGreaterThan(1)
    expect(store.getSnapshot(key)).toBe(held)
    off()
    store.dispose()
  })

  it('SA5 the claim is never written to the caches', async () => {
    const { store, pf, key, io } = boot({ device: fakeDevice(listed) })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(5000)                 // past the persist debounce
    expect(store.getSnapshot(key).absentProvisional).toBe(true)
    expect(io.idbPutMonotonic).not.toHaveBeenCalled()
    expect(io.memPutMonotonic).not.toHaveBeenCalled()
    expect(memPeekEntry(SYM, '5')).toBeFalsy()
    off()
    store.dispose()
  })

  it("SA6 a warm's ask is not satisfied by the claim, and a failed ask starts no cooldown", async () => {
    const request = vi.fn(async () => ({ error: 'warming' }))
    const { store, pf, key } = boot({ device: fakeDevice(listed), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    const s = await pf.ensure(key)                          // (the default `until` holds `unavailable`, and `local`)
    expect(request, 'the server was asked').toHaveBeenCalledTimes(1)
    expect(s.absentProvisional).toBe(true)
    expect(pf._stats().asked, 'no answer: no cooldown record is kept').toBe(0)
    store.dispose()
  })

  it('SA7 fail closed: no claim on any doubt', () => {
    // (the control: this very setup claims when the source says yes)
    { const { store, pf } = boot({ device: fakeDevice(listed) }); expect(pf.noDataNow(SYM, '5'), 'CONTROL').toBe(true); store.dispose() }
    const none = (s) => { expect(s?.absentProvisional).toBeFalsy(); expect(s?.error ?? null).toBeNull(); expect(s?.status ?? STATUS.EMPTY).toBe(STATUS.EMPTY) }
    // a source that has no such read (an older client)
    { const { store, pf, key } = boot({ device: fakeDevice() }); expect(pf.noDataNow(SYM, '5')).toBe(false); none(store.peek(key)); store.dispose() }
    // a source that says no, or anything but true
    for (const say of [() => false, () => null, () => 1, () => 'yes']) {
      const { store, pf, key } = boot({ device: fakeDevice(say) }); expect(pf.noDataNow(SYM, '5')).toBe(false); none(store.peek(key)); store.dispose()
    }
    // a source that throws
    { const { store, pf, key } = boot({ device: fakeDevice(() => { throw new Error('boom') }) }); expect(pf.noDataNow(SYM, '5')).toBe(false); none(store.peek(key)); store.dispose() }
    // the device store off
    { const { store, pf, key } = boot({ device: null }); expect(pf.noDataNow(SYM, '5')).toBe(false); none(store.peek(key)); store.dispose() }
    // keys the device does not serve: never even asked (the extended 60m grid, W, M, a window)
    {
      const device = fakeDevice(() => true)
      const { store, pf } = boot({ device })
      expect(pf.noDataNow(SYM, '60', { showExtended: true })).toBe(false)
      expect(pf.noDataNow(SYM, 'W')).toBe(false)
      expect(pf.noDataNow(SYM, 'M')).toBe(false)
      expect(pf.noDataNow(SYM, '5', { viewWindow: { to: OPEN } })).toBe(false)
      expect(device.absent).not.toHaveBeenCalled()
      none(store.peek(keyOf({ sym: SYM, tf: '60', session: 'eth' })))
      // ...while the regular 60m grid of the same source is asked (NON-VACUITY of the four above)
      expect(pf.noDataNow(SYM, '60', { showExtended: false })).toBe(true)
      store.dispose()
    }
    // a page that saw a kill (or the member's Off): the device's word counts for nothing
    {
      noteDeviceStoreStopped()
      const device = fakeDevice(listed)
      const { store, pf, key } = boot({ device })
      expect(pf.noDataNow(SYM, '5')).toBe(false)
      expect(device.absent).not.toHaveBeenCalled()
      none(store.peek(key))
      store.dispose()
      __resetChartSpeedForTests()
    }
    // an entry that holds rows (a saved copy in memory): the rows stand
    {
      realMemPut(SYM, '5', rows(), { savedAt: AFTER_CLOSE })
      const { store, pf, key } = boot({ device: fakeDevice(listed) })
      expect(pf.noDataNow(SYM, '5')).toBe(false)
      const s = store.peek(key)
      expect(s.bars.length, 'NON-VACUITY: the saved copy landed').toBe(rows().length)
      expect(s.absentProvisional).toBeFalsy()
      expect(s.error).toBeNull()
      store.dispose()
    }
  })

  it('SA8 a list that reaches the page after the entry was made is found by the next look', async () => {
    let has = false
    const device = fakeDevice((s, t) => has && listed(s, t))
    const { store, pf, key } = boot({ device })
    expect(pf.noDataNow(SYM, '5')).toBe(false)              // the entry exists now, empty
    expect(store.peek(key).status).toBe(STATUS.EMPTY)
    has = true
    expect(pf.noDataNow(SYM, '5'), 'the same look, a moment later').toBe(true)
    // ...and the switch's device re-read claims it too (its own door)
    const b = boot({ device: fakeDevice(() => has) })
    b.store.getSnapshot(b.key)
    has = false
    expect(b.pf.noDataNow(SYM, '5')).toBe(false)
    has = true
    await expect(b.store.persist.refreshDevice(b.key)).resolves.toBe(true)
    expect(b.store.peek(b.key).absentProvisional).toBe(true)
    b.store.dispose()
    store.dispose()
  })

  it("SA9 noDataNow is the entry's status", async () => {
    // the server's own no_data, with the device store OFF
    const request = vi.fn(async () => NO_DATA)
    const { store, pf, key } = boot({ device: null, request })
    expect(pf.noDataNow(SYM, '5')).toBe(false)
    await pf.ensure(key)
    expect(store.peek(key).restSeen).toBe(true)
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    expect(pf.noDataNow('', '5')).toBe(false)
    expect(pf.noDataNow(SYM, '')).toBe(false)
    store.dispose()
  })

  it('SA10 an entry the server has answered with nothing is never put to the list', async () => {
    let has = false
    const device = fakeDevice((s, t) => has && listed(s, t))
    // the server's answer: 200, no rows, and no no_data (so the entry holds nothing and no error, but IS answered)
    const request = vi.fn(async () => ({ ...answer(), bars: [] }))
    const { store, key } = boot({ device, request })
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(20)
    const s0 = store.peek(key)
    expect(s0.restSeen, 'NON-VACUITY: the server answered').toBe(true)
    expect(s0.bars.length + (s0.developing ? 1 : 0), 'NON-VACUITY: with nothing').toBe(0)
    expect(s0.error, 'NON-VACUITY: and no error').toBeNull()
    has = true                                              // the list reaches the page now
    device.absent.mockClear()
    store.persist.hydrateMem(key)                           // the door that asks the list (a switch's look)
    expect(device.absent, 'the list was asked about an answered entry').not.toHaveBeenCalled()
    expect(store.peek(key)).toBe(s0)
    expect(store.peek(key).absentProvisional).toBeFalsy()
    off()
    store.dispose()
    // CONTROL: the same door, the same list, an entry the server has NOT answered: asked, and claimed
    const c = boot({ device: fakeDevice(listed) })
    c.store.persist.hydrateMem(c.key)
    expect(c.store.peek(c.key).absentProvisional).toBe(true)
    c.store.dispose()
  })
})
