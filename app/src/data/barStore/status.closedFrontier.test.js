// THE STORE'S STATUS OF A CLOSED DAY'S COPY (2026-12-08, the second review of #4348): every chart cell paints by it
// (useBarSnapshotBars `PAINTS.has(status)`: a first mount, a multichart / grid cell, the double buffer's hidden chart, a
// timeframe press whose key answered earlier in this page life), and the LIVE badge reads the same rule. A thin name warmed
// on Friday at 14:00 (its tail `verified` through 14:00) read CURRENT all weekend (marketSession intradayBarCurrentness:
// "no expectation"); it is UPDATING now (a catch-up, never current), until it reaches the view's last close or is proved
// through it. The device rule (deviceCopyFresh) already asked a copy to reach that close: pinned here beside it.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf, STATUS } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { deviceCopyFresh } from '../deviceStore/fresh'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000
}
const bar = (t) => ({ t, o: 10, h: 10.1, l: 9.9, c: 10.05, v: 100 })
const rows = (iso, from, last) => { const out = []; for (let m = from; m <= last; m += 20) out.push(bar(et(iso, Math.floor(m / 60), m % 60))); return out }
const SAT = et('2026-12-05', 12, 0)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The 5m key answered at `landedAt` with `bars` and the proof `vt` (`verified`), its status read again at `readAt`. */
function held({ landedAt, readAt, bars, vt, tailStatus = 'verified' }) {
  vi.setSystemTime(landedAt * 1000)
  const store = createBarStore({
    request: vi.fn(async () => { throw new Error('no network in this rail') }),
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const key = keyOf({ sym: 'QTHN', tf: '5' })
  store.registry.dispatch(key, { type: 'rest-full', key, payload: {
    ticker: 'QTHN', tf: '5', bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:QTHN:5:eth-clock',
    series_rev: 9000, history_rev: 1, verified_through: vt, complete_through: null, tail_status: tailStatus, developing: null,
  } })
  expect(store.peek(key).restSeen, 'NON-VACUITY: the server answer is held').toBe(true)
  vi.setSystemTime(readAt * 1000)
  store.registry.tick()
  return store.peek(key).status
}

describe("the store's status of a closed day's copy", () => {
  it('the Friday 14:00 copy (13:50 tail, verified through 14:00) is UPDATING on Saturday, never CURRENT', () => {
    expect(held({ landedAt: et('2026-12-04', 14, 0, 30), readAt: SAT, bars: rows('2026-12-04', 570, 830), vt: et('2026-12-04', 14, 0) }))
      .toBe(STATUS.UPDATING)
  })
  it('...and at 02:00 on a weekday (a Monday copy), and on a holiday (a Wednesday copy, read on Thanksgiving)', () => {
    expect(held({ landedAt: et('2026-12-07', 14, 0, 30), readAt: et('2026-12-08', 2, 0), bars: rows('2026-12-07', 570, 830), vt: et('2026-12-07', 14, 0) }))
      .toBe(STATUS.UPDATING)
    expect(held({ landedAt: et('2026-11-25', 14, 0, 30), readAt: et('2026-11-26', 12, 0), bars: rows('2026-11-25', 570, 830), vt: et('2026-11-25', 14, 0) }))
      .toBe(STATUS.UPDATING)
  })
  it('controls: a copy reaching the 15:55 bucket, or proved through the close, is CURRENT on Saturday', () => {
    expect(held({ landedAt: et('2026-12-04', 16, 5), readAt: SAT, bars: [...rows('2026-12-04', 570, 930), bar(et('2026-12-04', 15, 55))], vt: et('2026-12-04', 16, 5) }))
      .toBe(STATUS.CURRENT)
    expect(held({ landedAt: SAT, readAt: SAT, bars: rows('2026-12-04', 570, 830), vt: et('2026-12-04', 20, 0) }))
      .toBe(STATUS.CURRENT)
  })
})

describe('the device rule already asks the copy to reach the last close (unchanged)', () => {
  it('a device copy through Friday 14:00 is not fresh on Saturday; one through the 16:00 close is', () => {
    expect(deviceCopyFresh(et('2026-12-04', 14, 0), '5', SAT * 1000)).toBe(false)
    expect(deviceCopyFresh(et('2026-12-04', 16, 0), '5', SAT * 1000)).toBe(true)
  })
})
