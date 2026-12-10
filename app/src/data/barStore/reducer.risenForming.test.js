// ⛔ (2026-12-10, review of #4616) A CORRECTED HISTORY DOES NOT TAKE THE FORMING CANDLE BACK. The full answer of a risen
// history replaces the entry; read a few seconds behind the stream, it carries the same forming bar with a lower high and
// less volume. Held and answered, the two merge by the ordinary rule. Synthetic prices; the reducer alone (the property
// suite checks the same thing over shuffled streams).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-18'
const at = (m) => etUnix(DAY, m)
const FORM = at(10 * 60 + 45)
const NOW = (FORM + 70) * 1000
const ctx = { nowMs: NOW, streamLive: true }
const closed = (k = 1) => [10 * 60 + 30, 10 * 60 + 35, 10 * 60 + 40].map((m, i) => ({ t: at(m), o: (100 + i) * k, h: (102 + i) * k, l: (99 + i) * k, c: (101 + i) * k, v: 50 }))
const forming = (h, l, c, v, k = 1) => ({ t: FORM, o: 103 * k, h: h * k, l: l * k, c: c * k, v })
const full = (over = {}) => ({ type: ACTION.REST_FULL, payload: { ticker: 'SIM', tf: '5', bars: closed(), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock',
  history_rev: 5, series_rev: 1000, complete_through: FORM, tail_status: 'current', developing: forming(104, 102.5, 103.5, 40), ...over } })
const push = (h, l, c, v, rev) => ({ type: ACTION.PUSH_BAR, event: { sym: 'SIM', tf: '5', bar: { ...forming(h, l, c, v), t: FORM * 1000 }, rev } })
const dev = (s) => s.developing && [s.developing.t, s.developing.h, s.developing.l, s.developing.v]

/** the entry: an answer, then the live feed's newer frame */
function live() {
  const s0 = reduce(initialState(keyOf({ sym: 'SIM', tf: '5' }), ctx), full(), ctx)
  const s = reduce(s0, push(109, 101, 108, 900, 3000), ctx)
  expect(dev(s), 'NON-VACUITY: the live candle').toEqual([FORM, 109, 101, 900])
  return s
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('a risen history whose answer carries the forming candle, behind the stream', () => {
  it('the candle keeps its high, low and volume; the history is the new one, and the same answer again changes nothing', () => {
    const a = full({ history_rev: 6, series_rev: 2000, developing: forming(105, 102, 104, 300) })
    const s = reduce(live(), a, ctx)
    expect(s.historyRev).toBe(6)
    expect(dev(s)).toEqual([FORM, 109, 101, 900])
    expect(reduce(s, a, ctx)).toBe(s)
  })
  it('an answer ahead of it is taken', () => {
    const s = reduce(live(), full({ history_rev: 6, series_rev: 4000, developing: forming(112, 100, 111, 1500) }), ctx)
    expect(dev(s)).toEqual([FORM, 112, 100, 1500])
  })
  it('CONTROL other prices (no shared bar closes the same): the answer\x27s candle, as before', () => {
    const s = reduce(live(), full({ history_rev: 6, series_rev: 2000, bars: closed(0.5), developing: forming(105, 102, 104, 300, 0.5) }), ctx)
    expect(dev(s)).toEqual([FORM, 52.5, 51, 300])
  })
  it('CONTROL an answer with no shared bar: its own candle', () => {
    const s = reduce(live(), full({ history_rev: 6, series_rev: 2000, bars: [], developing: forming(105, 102, 104, 300) }), ctx)
    expect(dev(s)).toEqual([FORM, 105, 102, 300])
  })
})
