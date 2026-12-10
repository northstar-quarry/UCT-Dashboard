// THE DEVICE'S ROWS UNDER ANOTHER COPY'S NAME (2026-12-10, market-hours sweep: 23 of 48 late /charts switches waited for
// the server on `pre=held:lake` / `held:idb`). A device copy a list warmed, joined since by the lake's history or a saved
// copy, is named after the one that joined ('lake', 'idb'), and the device rule still refuses it once it is two minutes
// old. Nothing read the device again for it: it is not the device's by name, and inside its own bucket no bar is missing,
// so the clock does not call it behind either. The real store and prefetch, a fake device source, a server that never
// answers. Fri 2026-11-20, 5m, warmed 11:01:30 ET, pressed 11:04:30, the same bucket.
//   J1 (red first) joined by the lake   J2 (red first) by a deeper saved answer: both paint from the device, forming bar
//      and all   J3 CONTROL: pressed while still fresh, nothing is vouched
//   J4 CONTROL: a forming bar read LATER than the device is complete to is kept   J5 ...and given up to one complete past it
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const WED = '2026-11-18', THU = '2026-11-19', FRI = '2026-11-20'
const etOpen = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 14 * 3600 + 30 * 60
const et = (hh, mm, ss = 0) => etOpen(FRI) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
const rth = (iso, n = 78) => Array.from({ length: n }, (_, i) => {
  const t = etOpen(iso) + i * 300, o = 50 + ((t / 300) % 23) / 4
  return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i }
})
const T11 = et(11, 0)
/** The device's copy complete through `through`: every closed bucket, and the 11:00 one as it stands. */
const copy = (through, forming) => (forming
  ? { rows: [...rth(THU), ...rth(FRI, 18), { t: T11, o: 60, h: 61, l: 59, c: 60, v: through - T11 }], through, savedAt: through * 1000, formingT: T11 }
  : { rows: [...rth(THU), ...rth(FRI, 18)], through, savedAt: through * 1000 })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function warmed({ forming = true } = {}) {
  const cur = { through: et(11, 1), forming }
  const device = { peek: () => null, read: vi.fn(() => { const c = copy(cur.through, cur.forming); return new Promise((res) => setTimeout(() => res(c), 10)) }) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  vi.setSystemTime(et(11, 1, 30) * 1000)
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const key = keyOf({ sym: 'NEWB', tf: '5' })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  pf.deviceWarm('NEWB', '5')
  await vi.advanceTimersByTimeAsync(30)
  expect(pf.deviceVerdict('NEWB', '5'), 'NON-VACUITY: the warmed copy paints').toMatchObject({ paints: true })
  return { store, device, cur, key, pf }
}
const lake = (b) => b.store.registry.dispatch(b.key, { type: ACTION.LAKE_HIT, key: b.key, payload: { sym: 'NEWB', bars: [...rth(WED), ...rth(THU)] } })
const saved = (b, bars, savedAt) => b.store.registry.dispatch(b.key, { type: ACTION.IDB_HIT, key: b.key, payload: {
  sym: 'NEWB', bars, cache_key: 'b1:NEWB:5:rth', history_rev: 3, series_rev: 9000, saved_at: savedAt * 1000 } })
/** The press at `sec`, the device complete to `through`: what the switch's prepare reports within 60 ms. */
async function press(b, sec, through = Math.floor(sec / 60) * 60) {
  vi.setSystemTime(sec * 1000)
  b.cur.through = through
  b.device.read.mockClear()
  const ctl = new AbortController()
  let out = 'pending'
  b.pf.prepareForDisplay('NEWB', '5', { need: 50, showExtended: false, signal: ctl.signal }).then((r) => { out = r })
  await vi.advanceTimersByTimeAsync(60)
  ctl.abort()
  return out
}

describe('a device copy another copy joined, pressed in the same bucket two minutes on', () => {
  for (const [name, join, src] of [
    ['J1 the lake', lake, 'lake'],
    ['J2 a saved answer, deeper', (b) => saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 6)], et(10, 0)), 'idb'],
  ]) {
    it(`${name}: the device is read again and its copy paints, forming bar and all`, async () => {
      const b = await warmed()
      join(b)
      expect(b.store.peek(b.key), 'NON-VACUITY: renamed, still the device rows').toMatchObject({ source: src, deviceRows: true })
      const n = b.store.peek(b.key).bars.length
      expect(await press(b, et(11, 4, 30))).toBe('current')
      const s = b.store.peek(b.key)
      expect(b.pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: true, held: 'device' })
      expect(s.developing).toMatchObject({ t: T11, v: 240 })
      expect(s.bars.length, 'the joined history stays').toBe(n)
      expect(s.bars[0].t).toBe(etOpen(WED))
      expect(b.device.read, 'one read').toHaveBeenCalledTimes(1)
      b.store.dispose()
    })
  }

  it('J3 CONTROL: pressed while it is still fresh, it paints as it is and the device is not asked', async () => {
    const b = await warmed()
    saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 6)], et(10, 0))
    expect(await press(b, et(11, 2, 30))).toBe('current')
    expect(b.device.read).not.toHaveBeenCalled()
    expect(b.store.peek(b.key).source).toBe('idb')
    b.store.dispose()
  })

  it('J4 CONTROL: a forming bar read later than the device is complete to is not given up for it', async () => {
    const b = await warmed({ forming: false })                  // (no trade in the bucket yet)
    vi.setSystemTime(et(11, 4, 25) * 1000)
    saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 18), { t: T11, o: 60, h: 64, l: 59, c: 63, v: 12000 }], et(11, 4, 20))
    const held = b.store.peek(b.key)
    expect(held, 'NON-VACUITY: the saved copy’s forming bar over the device rows').toMatchObject({ source: 'idb', deviceRows: true, developing: { t: T11, v: 12000 } })
    b.cur.forming = true
    expect(await press(b, et(11, 4, 30), et(11, 4))).toBe('pending')
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(held)
    b.store.dispose()
  })

  it('J5 ...and is, for a copy complete past it', async () => {
    const b = await warmed({ forming: false })
    vi.setSystemTime(et(11, 2, 25) * 1000)
    saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 18), { t: T11, o: 60, h: 64, l: 59, c: 63, v: 12000 }], et(11, 2, 20))
    b.cur.forming = true
    expect(await press(b, et(11, 4, 30), et(11, 4))).toBe('current')
    expect(b.store.peek(b.key).developing).toMatchObject({ t: T11, v: 240 })
    b.store.dispose()
  })
})
