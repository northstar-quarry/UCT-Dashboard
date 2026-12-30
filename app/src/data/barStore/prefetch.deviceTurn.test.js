// THE DEVICE'S COPY IN THE FIRST SECONDS AFTER A BAR CLOSES (2026-12-30, pressSwitch `turn`; prefetch `_deviceTurn`). The device has a
// minute 7 to 10 s after it ends, so its 1m copies were refused for that long in every minute, for the one candle that had just closed.
//   D1  the rule itself, at the turn of each timeframe: allowed for TURN_HELD_MS when that candle is all that is missing
//   D2  (never) a minute less, the session's first bar, a session that is over, an extended view of a regular-session copy, the kill
//   D3  through the real store: a press shows it with nothing asked; from TURN_HELD_MS on it waits, as before
//   D4  the server's answer that then lands without that candle changes nothing (the answers' own rule: prefetch.turn.test.js)
//   K1  the switch off, and the server's kill: as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, deviceRefusalOf, TURN_HELD_MS, TURN_DRAWN_MS } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf } from './testing/quietMarket'
import { turnAnswer } from './testing/turnMarket'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressTurnForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const KILL = 'uct_chart_speed'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
const TRADES = [...steady(et(THU, 9, 30), et(THU, 15, 59)), ...steady(T(9, 30), T(15, 59))]
let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); __setPressTurnForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** The rule's word on a device copy of `tf` complete through `through`, at `at` (unix s). */
const word = (tf, at, through, { ext = false, both = ext, ...more } = {}) =>
  deviceRefusalOf({ key: keyOf({ sym: 'QQ', tf }), sym: 'QQ', tf, deviceRows: true, restSeen: false, deviceExt: both }, { extended: ext, through, nowMs: at * 1000, ...more })

describe('D: the rule', () => {
  it.each([['1', [10, 31]], ['1', [9, 32]], ['5', [10, 35]], ['5', [9, 40]], ['15', [10, 45]], ['30', [11, 0]], ['60', [11, 30]]])('D1 %sm at %j', (tf, turn) => {
    const t = T(...turn), held = TURN_HELD_MS / 1000
    expect([0, 1, held - 0.001].map((s) => word(tf, t + s, t - 60)), 'inside').toEqual([null, null, null])
    expect(word(tf, t + held, t - 60), 'just past it').toBe('stale')
    expect(word(tf, t + held, t), 'NON-VACUITY: the candle is in').toBe(null)
    expect(word(tf, t - 0.5, t - 60), 'NON-VACUITY: before the turn nothing is missing').toBe(null)
    expect([word(tf, t + 1, t - 61), word(tf, t + 1, t - 120)], 'more than that candle is missing').toEqual(['stale', 'stale'])
  })
  it('D1b the chart itself draws it for half a second longer (TURN_DRAWN_MS)', () => {
    const t = T(10, 31)
    expect(TURN_DRAWN_MS).toBeGreaterThan(TURN_HELD_MS)
    expect(TURN_DRAWN_MS, 'a candle that closed 3 s ago is one the chart must have').toBeLessThanOrEqual(3000)
    expect(word('1', t + 2.9, t - 60, { turnMs: TURN_DRAWN_MS })).toBe(null)
    expect(word('1', t + TURN_DRAWN_MS / 1000, t - 60, { turnMs: TURN_DRAWN_MS })).toBe('stale')
  })
  it.each([['1', [9, 31]], ['5', [9, 35]], ['15', [9, 45]], ['30', [10, 0]], ['60', [10, 30]]])("D2 the session's first %sm bar", (tf, turn) => {
    const t = T(...turn)
    expect(word(tf, t + 1, t - 60)).toBe('stale')
    expect(word(tf, t + 1, t), 'NON-VACUITY').toBe(null)
  })
  it('D2b extended hours: a copy of both sessions, not one of the regular session alone', () => {
    const t = T(17, 5)
    expect(word('5', t + 1, t - 60, { ext: true })).toBe(null)
    expect(word('5', t + 1, t - 120, { ext: true })).toBe('stale')
    expect(word('5', t + 1, t - 60, { ext: true, both: false })).toBe('ext-hours')
    expect([word('1', T(4, 1, 1), T(4), { ext: true }), word('1', T(4, 2, 1), T(4, 1), { ext: true })], "the session's first bar, the next one").toEqual(['stale', null])
  })
  it('D2c the last bar of the day, and a kill', () => {
    expect(word('1', T(16, 0, 1), T(15, 59))).toBe('stale')
    expect(word('1', T(10, 31, 1), T(10, 30), { killed: true })).toBe('killed')
  })
  it.each([['the switch', () => __setPressTurnForTests(false)], ["the server's kill", () => { document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests() }]])('K1 %s: as before', (_what, off) => {
    off()
    expect(['1', '5', '15', '30', '60'].map((tf) => word(tf, T(11, 30, 1), T(11, 29)))).toEqual(Array(5).fill('stale'))
    expect(word('1', T(11, 30, 1), T(11, 30))).toBe(null)
  })
})

describe('D: through the store', () => {
  /** A device whose copy of QQ is complete through the minute that ended `lagS` before the page's clock, a server that answers after 90 ms. */
  function world(tf, start, through) {
    vi.setSystemTime(start * 1000)
    const asked = []
    const rows = rowsOf(TRADES, tf, { upto: through })
    const forming = rows.length && tf !== '1' && rows.at(-1).t + Number(tf) * 60 > through ? rows.at(-1).t : null
    const hit = () => ({ rows, n: rows.length, through, savedAt: through * 1000, formingT: forming })
    const is = (s, t) => s === 'QQ' && t === tf
    const store = createBarStore({
      request: (url) => new Promise((resolve) => { asked.push(url); setTimeout(() => resolve(turnAnswer('QQ', TRADES, tf, Date.now())), 90) }),
      device: { peek: vi.fn((s, t) => (is(s, t) ? hit() : null)), read: vi.fn(async (s, t) => (is(s, t) ? hit() : null)) }, history: null,
      io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
      stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    })
    open.push(store)
    return { store, asked, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }), held: () => store.peek(keyOf({ sym: 'QQ', tf })) }
  }
  const shows = (w, tf) => w.pf.peekDisplayable('QQ', tf, { showExtended: false })

  it.each([['1', T(10, 31), T(10, 29)], ['5', T(10, 35), T(10, 30)], ['60', T(11, 30), T(10, 30)]])('D3 %sm: shown with nothing asked; past its time it waits', async (tf, turn, lastBar) => {
    const w = world(tf, turn + 1, turn - 60)
    shows(w, tf)
    await vi.advanceTimersByTimeAsync(5)
    expect(w.held()?.source, 'NON-VACUITY: the device copy is held').toBe('device')
    expect(Math.max(w.held().bars.at(-1).t, w.held().developing?.t ?? 0), 'NON-VACUITY: it ends where it should').toBe(lastBar)
    expect(shows(w, tf)).toBe(true)
    expect(w.asked).toEqual([])
    __setPressTurnForTests(false)
    expect(shows(w, tf), 'NON-VACUITY: refused before').toBe(false)
    __setPressTurnForTests(true)
    await vi.advanceTimersByTimeAsync(TURN_HELD_MS - 1000)
    expect(shows(w, tf)).toBe(false)
  })

  it('D4 the answer that lands next, without that candle: still shown', async () => {
    const w = world('1', T(10, 31, 1), T(10, 30))
    shows(w, '1')
    await vi.advanceTimersByTimeAsync(5)
    expect(shows(w, '1')).toBe(true)
    const off = w.store.subscribe(keyOf({ sym: 'QQ', tf: '1' }), () => {})   // (the chart, shown: its own request)
    await vi.advanceTimersByTimeAsync(150)
    expect([w.held().restSeen, w.held().bars.at(-1).t], 'NON-VACUITY: answered, without the 10:30 candle').toEqual([true, T(10, 29)])
    expect(shows(w, '1')).toBe(true)
    off()
  })
})
