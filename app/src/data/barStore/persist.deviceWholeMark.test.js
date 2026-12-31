// THE WHOLE-SERIES MARK IS READABLE IN THE WAKE OF THE COPY THAT BRINGS IT (2026-12-21, review of #5761). persist
// `_deviceHit` noted `wholeFirst` AFTER its dispatch. The registry wakes the key's subscribers INSIDE the dispatch, and the
// daily hold's watcher is one of them (prefetch.watch): it asks whether anything more is coming for the set
// (useSymbolHandoff `ready` -> prefetch.deviceWhole -> persist.deviceWhole). On a whole copy's FIRST landing that read
// "the deep history is due", nothing woke the watcher again, and the switch waited out its 400 ms bound with the whole
// series in hand. Through the real store (registry + reducer + persist + network), a fake device, a server that never
// answers. Thu 2026-12-10 11:00 ET, a monthly key.
//   PW1 (red first) inside the wake of the copy's first landing: deviceWhole is true and deepPending is false
//   PW2 a copy the reducer refuses (another price basis) leaves the mark as it was: not whole
//   PW3 a later copy that names no whole series leaves the mark the earlier one set
//   PW4 the switch off (components/chart/pressSwitch `wholeCopy`): the mark comes after the wake, as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __setPressWholeCopyForTests, __setPressPriceDisputeForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = Date.UTC(2026, 11, 10, 16, 0)                      // Thu 2026-12-10 11:00 ET
const THROUGH = NOW / 1000 - 60
/** `n` months ending December 2026 (unix s of each first day), prices x `k`. */
const months = (n, k = 1) => Array.from({ length: n }, (_, i) => { const j = n - 1 - i; return { t: Date.UTC(2026, 11 - j, 1) / 1000, o: 50 * k, h: 60 * k, l: 40 * k, c: (50 + (i % 7)) * k, v: 100 + i } })
/** `n` days ending Thu 2026-12-10 (unix s), prices x `k`. */
const days = (n, k = 1) => Array.from({ length: n }, (_, i) => ({ t: Date.UTC(2026, 11, 10) / 1000 - (n - 1 - i) * 86400, o: 50 * k, h: 60 * k, l: 40 * k, c: (50 + (i % 5)) * k, v: 100 + i }))
const hit = (rows, extra = {}) => ({ rows, n: rows.length, through: THROUGH, savedAt: THROUGH * 1000, formingT: rows.at(-1).t, lastT: rows.at(-1).t, wholeFrom: rows[0].t, ...extra })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { __setPressWholeCopyForTests(true); memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear(); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.clear(); __setPressWholeCopyForTests(null); __setPressPriceDisputeForTests(null) })

function boot(tf = 'M') {
  const cur = { copy: null }
  const device = { peek: () => null, read: vi.fn((s, t) => new Promise((res) => setTimeout(() => res(s === 'NEWB' && t === tf ? cur.copy : null), 10))) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  return { store, device, cur, key: keyOf({ sym: 'NEWB', tf }) }
}
async function land(b, c) {
  b.cur.copy = c
  const read = b.store.persist.refreshDevice(b.key, { urgent: true })
  await vi.advanceTimersByTimeAsync(30)
  return read
}

describe('the whole-series mark of a device copy', () => {
  it('PW1 is set when the copy’s own dispatch wakes the key: whole, and no deep history due', async () => {
    const b = boot()
    b.store.registry.acquire(b.key)
    expect(b.store.deepPending(b.key), 'NON-VACUITY: due while nothing proves the series whole').toBe(true)
    const seen = []
    const off = b.store.registry.subscribe(b.key, () => { seen.push([b.store.peek(b.key).source, b.store.persist.deviceWhole(b.key), b.store.deepPending(b.key)]) }, { wake: 'all' })
    expect(await land(b, hit(months(145)))).toBe(true)
    expect(seen.length, 'NON-VACUITY: the dispatch woke the subscriber').toBeGreaterThan(0)
    expect(seen[0]).toEqual(['device', true, false])
    off()
    b.store.dispose()
  })

  it('PW4 the switch off: the first wake reads "not whole", as before; the mark stands after it', async () => {
    __setPressWholeCopyForTests(false)
    const b = boot()
    b.store.registry.acquire(b.key)
    const seen = []
    const off = b.store.registry.subscribe(b.key, () => { seen.push(b.store.persist.deviceWhole(b.key)) }, { wake: 'all' })
    expect(await land(b, hit(months(145)))).toBe(true)
    expect(seen[0]).toBe(false)
    expect(b.store.persist.deviceWhole(b.key)).toBe(true)
    off()
    b.store.dispose()
  })

  // (2026-12-30: with `uct.press.priceDispute` neither copy is held then, prefetch.priceDispute.test.js; off, the saved rows stay)
  it.each([['neither is held', true], ['the switch off: the saved rows stay', false]])('PW2 a copy on another price basis leaves the mark as it was: %s', async (_, on) => {
    __setPressPriceDisputeForTests(on)
    const b = boot('D')
    b.store.registry.dispatch(b.key, { type: ACTION.IDB_HIT, key: b.key, payload: { sym: 'NEWB', bars: days(90).slice(0, 89), saved_at: NOW - 3600e3 } })
    const before = b.store.peek(b.key)
    expect(before.source, 'NON-VACUITY: a saved copy with no stamp').toBe('idb')
    await land(b, hit(days(90, 2)))
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    if (on) expect([b.store.peek(b.key).priceDispute, b.store.peek(b.key).bars.length]).toEqual([true, 0])
    else expect(b.store.peek(b.key), 'never joined').toBe(before)
    expect(b.store.persist.deviceWhole(b.key), 'the refused copy’s mark does not stand on the saved rows').toBe(false)
    b.store.dispose()
  })

  it('PW3 a later copy that names no whole series leaves the earlier mark', async () => {
    const b = boot('D')
    expect(await land(b, hit(days(90)))).toBe(true)
    expect(b.store.persist.deviceWhole(b.key)).toBe(true)
    vi.setSystemTime(NOW + 120e3)
    const rows = days(90).map((r, i) => (i === 89 ? { ...r, c: 59 } : r))
    expect(await land(b, hit(rows, { through: THROUGH + 120, savedAt: (THROUGH + 120) * 1000, wholeFrom: undefined })), 'NON-VACUITY: the newer copy moved the entry').toBe(true)
    expect(b.store.persist.deviceWhole(b.key)).toBe(true)
    b.store.dispose()
  })
})
