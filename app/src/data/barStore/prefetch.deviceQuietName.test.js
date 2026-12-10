// A QUIET NAME'S DEVICE COPY (2026-12-10, market-hours sweep: 17 of 48 late /charts switches waited for the server on
// `pre=stale`, thin names on 1m nearly all). The device copy is read again at the press, and for a stock that has not
// traded since, the newer copy holds the very same rows: only its stamp (`through`, complete up to) is newer. The
// reducer called that "nothing changed", so the stamp was put back and the copy read 'stale' until the stock traded.
// The real store and prefetch, a fake device source, a server that never answers. Fri 2026-11-20.
//   Q1 (red first) 1m, 5m and 60m: the re-read copy paints   Q2 CONTROL: so does the same copy read for the first time
//   Q3 CONTROL: a newer copy the reducer refuses (another price basis) vouches for nothing: still 'stale'
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const etOpen = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 14 * 3600 + 30 * 60
const et = (hh, mm, ss = 0) => etOpen(FRI) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
/** A session's buckets of `min` minutes, the first `n` of them, prices x `k`. */
const rth = (iso, min, n, k = 1) => Array.from({ length: n }, (_, i) => {
  const t = etOpen(iso) + i * min * 60, o = (50 + ((t / 60) % 23) / 4) * k
  return { t, o, h: o + 0.5 * k, l: o - 0.5 * k, c: o + 0.25 * k, v: 1000 + i }
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function boot(tf, rows) {
  const cur = { rows, through: 0 }
  const device = { peek: () => null, read: vi.fn(() => new Promise((res) => setTimeout(() => res({ rows: cur.rows, through: cur.through, savedAt: cur.through * 1000 }), 10))) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  return { store, device, cur, key: keyOf({ sym: 'NEWB', tf }), pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** The wall clock at `sec`, the device complete through the minute before it. */
const at = (b, sec) => { vi.setSystemTime(sec * 1000); b.cur.through = Math.floor(sec / 60) * 60 }
/** The switch looks, the device's answer lands, the switch looks again (its wake). */
async function press(b, tf) {
  b.pf.peekDisplayable('NEWB', tf, { showExtended: false })
  await vi.advanceTimersByTimeAsync(30)
  return b.pf.peekDisplayable('NEWB', tf, { showExtended: false })
}

// each: its last trade, when a list warmed it, and the press; nothing traded in between
const CASES = [
  ['1', [...rth(THU, 1, 390), ...rth(FRI, 1, 91)], et(11, 2, 30), et(11, 6, 30)],
  ['5', [...rth(THU, 5, 78), ...rth(FRI, 5, 18)], et(11, 2, 30), et(11, 6, 30)],
  ['60', [...rth(THU, 60, 7), ...rth(FRI, 60, 1)], et(11, 2, 30), et(11, 20, 30)],
]

describe.each(CASES)('a name quiet since before it was warmed, %s minutes', (tf, rows, warmed, pressed) => {
  it('Q1 its copy, read again at the press, paints: the same rows, complete further on', async () => {
    const b = boot(tf, rows)
    at(b, warmed)
    b.pf.deviceWarm('NEWB', tf)
    await vi.advanceTimersByTimeAsync(30)
    expect(b.pf.deviceVerdict('NEWB', tf), 'NON-VACUITY: warmed, it paints').toMatchObject({ paints: true })
    const bars = b.store.peek(b.key).bars
    at(b, pressed)
    expect(b.pf.deviceVerdict('NEWB', tf, { peekOnly: true }), 'NON-VACUITY: old by the press').toMatchObject({ reason: 'stale' })
    expect(await press(b, tf)).toBe(true)
    expect(b.pf.deviceVerdict('NEWB', tf)).toMatchObject({ paints: true, held: 'device' })
    expect(b.store.persist.deviceThroughOf(b.key)).toBe(b.cur.through)
    expect(b.store.peek(b.key).bars, 'the rows are the very same').toBe(bars)
    b.store.dispose()
  })

  it('Q2 CONTROL: the same copy, read for the first time at the press', async () => {
    const b = boot(tf, rows)
    at(b, pressed)
    expect(await press(b, tf)).toBe(true)
    b.store.dispose()
  })
})

it('Q3 CONTROL: a newer copy on another price basis is refused, and its stamp with it', async () => {
  const b = boot('5', CASES[1][1])
  at(b, CASES[1][2])
  b.pf.deviceWarm('NEWB', '5')
  await vi.advanceTimersByTimeAsync(30)
  const was = b.store.persist.deviceThroughOf(b.key)
  at(b, CASES[1][3])
  b.cur.rows = [...rth(THU, 5, 78, 2), ...rth(FRI, 5, 18, 2)]
  expect(await press(b, '5')).toBe(false)
  expect(b.device.read.mock.calls.length, 'NON-VACUITY: it was read again').toBeGreaterThan(1)
  expect(b.store.persist.deviceThroughOf(b.key)).toBe(was)
  expect(b.pf.deviceVerdict('NEWB', '5', { peekOnly: true })).toMatchObject({ reason: 'stale' })
  b.store.dispose()
})
