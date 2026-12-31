// A PRESS ON AN INDEX, JUDGED BY WHEN THE SERVER READ ITS SOURCE (2026-12-30, `uct.press.indexClock`; the rule, against random moments:
// indexFeed.test.js). The server says nothing of the tail of SPX, NDX, RUT, DJX or VIX, so a press on one asked it again for a copy that could not have
// changed, and VIX, whose source is 15 minutes late, was "behind" all day.
//   IC1 the day is over: ONE answer is enough for the switch, the swap and a timeframe press, in the evening, at night, over the weekend and (SPX, not VIX)
//       before the next open; one read too early is asked again
//   IC2 while the server would answer with the very copy that is held, no press waits for it
//   IC3 VIX (and RUT) in the session, at its own time: shown while nothing newer is finished at its source, asked once a candle is
//   IC4 SPX in the session: as before
//   IC5 the swap to a hidden 1h chart of VIX, answered in this hour with a candle still being made: not shown as finished
//   IC6 a late name the page does not know is late: asked, never shown half-made
//   IC7 off, and under the server's kill: every press as before
//   IC8 what the store keeps: the time of the newest answer; none for a day chart
//   IC9 VIX's regular 1h chart: the clock's hours the server sent until it made them from the open are not judged (every press as before); its first
//       answer with the new ones leaves none of the old on a day it covers, and is judged from then on
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, endOf } from './testing/quietMarket'
import { isRthBar } from '../../components/chart/barTime'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended } from '../../utils/viewSession'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressIndexClockForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20', SAT = '2026-11-21', MON = '2026-11-23'
const KILL = 'uct_chart_speed'
const market = (from, to) => [THU, FRI, MON].flatMap((d) => steady(et(d, ...from), et(d, ...to)))
const NAMES = { SPX: { trades: market([9, 30], [15, 59]), late: 0 }, VIX: { trades: market([3, 15], [16, 14]), late: 900 }, RUT: { trades: market([9, 30], [15, 59]), late: 900 },
  DJX: { trades: market([9, 30], [15, 59]), late: 900 } }   // (DJX: late in this test alone, and the page does not know it)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  oldHours = false
  vi.useRealTimers(); setViewShowExtended(false); __setPressIndexClockForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

let oldHours = false   // IC9: the server before api/index_bars.py `_vix_hours`
/** The server's answer at `at` from the copy it read of its source at `read` (api/index_bars.py, services/bar_contract.py `_developing`): VIX's rows
 *  before the open and after the close too, whatever the view; its hours from the open under a key of their own. */
function answer(sym, tf, ext, at, read) {
  const slot = tf === '60' && (ext || oldHours) ? '60e' : tf, day = tf === 'D'
  let bars = day ? [] : rowsOf(NAMES[sym].trades, slot, { upto: read - NAMES[sym].late, rth: false })
  const last = bars.at(-1), end = last && endOf(last.t, slot), open = !!last && end > at
  if (last && !open && end > read) bars = bars.slice(0, -1)
  if (day) bars = [THU, FRI].map((t, i) => ({ t, o: 1, h: 2, l: 1, c: 1.5 + i, v: 0 }))
  const grid = tf === '60' && !ext ? 'rth-tv' : 'eth-clock'
  return { ticker: sym, tf, bars, contract: 1, grid, session: ext ? 'eth' : 'rth', cache_key: `${sym === 'VIX' && tf === '60' && !ext && !oldHours ? 'b2' : 'b1'}:${sym}:${tf}:${grid}`, series_rev: null, history_rev: null, verified_through: null,
    complete_through: null, developing: open ? { ...last, rev: at * 1000 } : null, refreshed_at: read, refresh_state: 'fresh' }
}
/** One page on `sym`. */
function page(sym, tf, { ext = true, start = et(THU, 9, 0) } = {}) {
  vi.setSystemTime(start * 1000)
  setViewShowExtended(ext)
  const key = keyOf({ sym, tf, session: ext ? 'eth' : 'rth' })
  let read = null, asked = 0
  const request = async (url) => {
    if (!String(url).startsWith('/api/bars/')) throw new Error('not in this rail')
    asked++
    const at = Math.floor(Date.now() / 1000)
    return answer(sym, tf, ext, at, read ?? at)
  }
  const store = createBarStore({
    request, stream: fakeStream(), pushEnabled: () => false, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => ext, random: () => 0 })
  const step = (ms) => vi.advanceTimersByTimeAsync(ms)
  const w = {
    held: () => store.peek(key), end: () => store.dispose(), asked: () => asked, go: (to) => step(Math.max(0, to * 1000 - Date.now())),
    /** a list's warm is answered at `at` from what the server read at `from` */
    async answered(at, from = at) {
      await w.go(at)
      read = from
      pf.prefetch([key], { priority: 'urgent' })
      await step(20)
      read = null
      expect(w.held()?.restSeen, 'the server answered').toBe(true)
    },
    /** at `at`: [the switch shows it at once, the swap does, a timeframe press does] */
    async looks(at) {
      await w.go(at)
      return [pf.peekDisplayable(sym, tf, { showExtended: ext }), pf.savedHold(sym, tf, { showExtended: ext }) === null, pf.edgeSettled(key, { showExtended: ext }) !== null]
    },
    /** a press at `at` that waits for the answer */
    async pressed(at) {
      await w.go(at)
      const n = asked
      let done = false
      pf.prepareForDisplay(sym, tf, { showExtended: ext }).then(() => { done = true })
      await step(5_000)
      expect(done, 'the press went on').toBe(true)
      return asked - n
    },
  }
  return w
}
const YES = [true, true, true]

describe('IC1 the day is over', () => {
  it.each([
    ['SPX', '1', true, [THU, 16, 33]], ['SPX', '5', true, [THU, 16, 33]], ['SPX', '30', true, [THU, 16, 33]], ['SPX', '5', false, [THU, 16, 18]], ['SPX', '60', false, [THU, 16, 18]], ['SPX', '60', true, [THU, 16, 33]],
    ['VIX', '30', false, [THU, 16, 18]], ['VIX', '60', false, [THU, 16, 18]],
  ])('%s %s minutes (extended hours: %s) read at %s: shown at every press until the next open', async (sym, tf, ext, read) => {
    const w = page(sym, tf, { ext })
    await w.answered(et(...read))
    for (const at of [[THU, 16, 50], [THU, 19, 30], [THU, 22, 0], [FRI, 3, 0], [FRI, 4, 30], [FRI, 9, 29, 50]]) expect([at.join(' '), ...await w.looks(et(...at))]).toEqual([at.join(' '), ...YES])
    expect(w.asked(), 'nothing was asked').toBe(1)
    const late = await w.looks(et(FRI, 11, 5))
    expect([late[0], late[2]], 'the next session is on').toEqual([false, false])
    w.end()
  })
  it('over the weekend, and VIX with its last quarter of an hour', async () => {
    for (const sym of ['SPX', 'VIX']) {
      const w = page(sym, '15', { start: et(FRI, 9) })
      await w.answered(et(FRI, 16, 33))
      expect([sym, w.held().bars.at(-1).t], 'its own last candle').toEqual([sym, sym === 'VIX' ? et(FRI, 16) : et(FRI, 15, 45)])
      for (const at of [[FRI, 18, 0], [SAT, 12, 0], [MON, 3, 0]]) expect([sym, ...await w.looks(et(...at))]).toEqual([sym, ...YES])
      expect((await w.looks(et(MON, 4, 20)))[0], 'before the open: SPX has nothing there, VIX trades').toBe(sym === 'SPX')
      w.end()
    }
  })
  it.each([['5', true, [16, 31]], ['5', false, [16, 16]], ['60', true, [16, 31]]])('%s minutes (extended hours: %s) read at %s is asked again: a late source may not have had the last candle', async (tf, ext, at) => {
    const w = page('DJX', tf, { ext })
    await w.answered(et(THU, ...at))
    expect((await w.looks(et(THU, 18, 0)))[0]).toBe(false)
    expect(await w.pressed(et(THU, 18, 1)), 'one answer').toBe(1)
    expect(await w.looks(et(THU, 20, 30)), '...is enough').toEqual(YES)
    w.end()
  })
  it('one that ended early for want of its last candle is not over', async () => {
    const w = page('SPX', '5')
    await w.answered(et(THU, 16, 40), et(THU, 16, 40))
    expect((await w.looks(et(THU, 17)))[0], 'CONTROL').toBe(true)
    w.end()
    const all = NAMES.SPX.trades
    NAMES.SPX.trades = all.filter(([t]) => t < et(THU, 15, 40))
    try {
      const x = page('SPX', '5')
      await x.answered(et(THU, 16, 40))
      expect((await x.looks(et(THU, 17)))[0]).toBe(false)
      x.end()
    } finally { NAMES.SPX.trades = all }
  })
})

describe('IC2 the server would answer with the very copy that is held', () => {
  it.each([
    ['VIX', '5', [11, 0, 30], [11, 5, 20], [11, 5, 40]], ['VIX', '1', [11, 0, 30], [11, 2, 20], [11, 2, 40]],
    ['SPX', '5', [16, 5, 10], [16, 10, 0], [16, 10, 20]], ['SPX', '5', [16, 2, 0], [16, 5, 30], [16, 7, 10]], ['SPX', '5', [10, 41, 0], [10, 44, 50], [10, 45, 10]],
  ])('%s %s minutes read at %s: shown at %s, asked at %s', async (sym, tf, read, same, later) => {
    const w = page(sym, tf)
    await w.answered(et(THU, ...read))
    const a = await w.looks(et(THU, ...same))
    expect([a[0], a[2]]).toEqual([true, true])
    const b = await w.looks(et(THU, ...later))
    expect([b[0], b[2]]).toEqual([false, false])
    w.end()
  })
})

describe('IC3 VIX in the session, at its own time', () => {
  // read at 11:00:30 its source is at 10:45:30: the 10:30 half hour is over by the clock and is still being made
  it.each([['30', [11, 14, 50], [11, 15, 10]], ['15', [11, 14, 50], [11, 15, 10]], ['60', [11, 14, 50], [11, 15, 10]], ['5', [11, 5, 40], null]])('%s minutes: shown at %s, asked at %s', async (tf, shown, later) => {
    const w = page('VIX', tf)
    await w.answered(et(THU, 11, 0, 30))
    const a = (await w.looks(et(THU, ...shown)))[0]
    expect(a).toBe(later !== null)   // (5 minutes: the 10:45 candle was half-made at 11:00:30 and is finished at 11:05:00)
    if (later) expect((await w.looks(et(THU, ...later)))[0]).toBe(false)
    expect(await w.pressed(et(THU, 11, 16)), 'one answer').toBe(1)
    expect((await w.looks(et(THU, 11, 18)))[0], 'and shown again').toBe(true)
    w.end()
  })
  it.each(['15', '30', '60'])('RUT, %s minutes: the same, its source is as late. CONTROL: DJX, late too and not known to be, is asked at both', async (tf) => {
    for (const [sym, shown] of [['RUT', true], ['DJX', false]]) {
      const w = page(sym, tf)
      await w.answered(et(THU, 11, 0, 30))
      expect([sym, (await w.looks(et(THU, 11, 14, 50)))[0], (await w.looks(et(THU, 11, 15, 10)))[0]]).toEqual([sym, shown, false])
      w.end()
    }
  })
  it.each(['1', '5', '15', '60'])('RUT, %s minutes, with extended hours: its source has nothing of today before 09:45, so yesterday\'s copy is shown at once until then', async (tf) => {
    const w = page('RUT', tf)
    await w.answered(et(THU, 16, 33))
    for (const m of [31, 38, 44]) expect(await w.looks(et(FRI, 9, m, 50)), `09:${m}:50`).toEqual(YES)
    expect([(await w.looks(et(FRI, 9, 46, 10)))[0], w.asked()]).toEqual([false, 1])
    w.end()
  })
  it.each([['11:00', THU, [11, 0], [11, 20], [11, 44, 50], [11, 45, 10]], ['04:00, the day\'s first', FRI, [4, 0], [4, 20], [4, 44, 50], [4, 45, 10]]])('the forming candle of %s is over on the clock and still being made at its source: shown until it is finished there', async (_, day, t, read, shown, later) => {
    const w = page('VIX', '30')
    await w.answered(et(day, ...read))
    expect([w.held().developing?.t, w.held().bars.length > 0], 'NON-VACUITY').toEqual([et(day, ...t), true])
    expect((await w.looks(et(day, ...shown)))[0]).toBe(true)
    expect((await w.looks(et(day, ...later)))[0]).toBe(false)
    w.end()
  })
})

describe('IC4 SPX in the session', () => {
  it.each([['1', [10, 45, 20], [10, 45, 50], [10, 46, 5]], ['5', [10, 46, 0], [10, 49, 50], [10, 50, 5]], ['30', [10, 46, 0], [10, 59, 50], [11, 0, 5]], ['60', [10, 46, 0], [10, 59, 50], [11, 0, 5]]])('%s minutes read at %s: shown at %s, asked at %s', async (tf, read, shown, later) => {
    for (const on of [true, false]) {
      __setPressIndexClockForTests(on)
      const w = page('SPX', tf)
      await w.answered(et(THU, ...read))
      expect([on, (await w.looks(et(THU, ...shown)))[0], (await w.looks(et(THU, ...later)))[0]]).toEqual([on, true, false])
      w.end()
    }
  })
  it('a copy of yesterday in the first candle of the day', async () => {
    const w = page('SPX', '5')
    await w.answered(et(THU, 17))
    expect((await w.looks(et(FRI, 9, 31)))[0]).toBe(false)
    w.end()
  })
})

describe('IC5 the swap to a hidden 1h chart of VIX', () => {
  it('answered at 11:03 with 10:00 still being made: swapped to until its source finished it, not after', async () => {
    const w = page('VIX', '60')
    await w.answered(et(THU, 11, 3))
    expect(w.held().bars.at(-1).t, 'NON-VACUITY: a finished candle by the clock').toBe(et(THU, 10))
    expect(await w.looks(et(THU, 11, 14))).toEqual([true, true, false])
    expect((await w.looks(et(THU, 11, 16))).slice(0, 2)).toEqual([false, false])
    w.end()
    __setPressIndexClockForTests(false)
    const x = page('VIX', '60')
    await x.answered(et(THU, 11, 3))
    expect((await x.looks(et(THU, 11, 16))).slice(0, 2), 'CONTROL, off: the half-made hour is shown').toEqual([true, true])
    x.end()
  })
})

describe('IC6 a late name the page does not know is late', () => {
  it.each(['5', '30', '60'])('%s minutes: asked whenever the server would read again', async (tf) => {
    const w = page('DJX', tf)
    await w.answered(et(THU, 11, 3))
    expect((await w.looks(et(THU, 11, 7)))[0], 'the server\'s own copy').toBe(true)
    expect((await w.looks(et(THU, 11, 16)))[0]).toBe(false)
    w.end()
  })
})

describe('IC7 off', () => {
  it.each([['the browser\'s or the build\'s 0', () => __setPressIndexClockForTests(false)], ['the server\'s kill, over all', () => {
    __setPressIndexClockForTests(true)
    document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests()
  }]])('%s: the evening press asks, on every one of them', async (_, off) => {
    off()
    const w = page('SPX', '5')
    await w.answered(et(THU, 16, 40))
    for (const at of [[17, 0], [18, 0], [19, 0]]) { const a = await w.looks(et(THU, ...at)); expect([a[0], a[2]]).toEqual([false, false]) }
    w.end()
    const v = page('VIX', '5')
    await v.answered(et(THU, 11, 0, 30))
    expect((await v.looks(et(THU, 11, 4)))[0], 'VIX, whose answer would be the very same').toBe(false)
    v.end()
  })
})

describe('IC8 what the store keeps', () => {
  it('the time of the newest answer, and none for a day chart', async () => {
    const w = page('SPX', '5')
    await w.answered(et(THU, 11, 0, 30), et(THU, 10, 58))
    expect(w.held().refreshedAt).toBe(et(THU, 10, 58))
    await w.pressed(et(THU, 11, 7))
    expect(w.held().refreshedAt).toBe(et(THU, 11, 7))
    w.end()
    const e = page('SPX', '5')
    await e.answered(et(THU, 16, 20))
    const rows = e.held().bars
    await e.pressed(et(THU, 16, 40))
    expect([e.held().bars === rows, e.held().refreshedAt], 'also where nothing else changed').toEqual([true, et(THU, 16, 40)])
    e.end()
    const d = page('SPX', 'D', { ext: false })
    await d.answered(et(THU, 11, 0, 30))
    expect([d.held().bars.length > 0, d.held().refreshedAt]).toEqual([true, null])
    d.end()
  })
})

describe('IC9 the regular 1h chart of VIX', () => {
  const drawn = (w) => { const s = w.held(); return [...s.bars, ...(s.developing ? [s.developing] : [])].filter((b) => isRthBar(b.t)).map((b) => b.t) }
  const hours = (d, m, n) => Array.from({ length: n }, (_, i) => et(d, 9 + (m ? 0 : 1) + i, m))
  it('the clock\'s hours: every press as with the switch off; the first answer from the open leaves none of them', async () => {
    const seen = []
    for (const on of [true, false]) {
      __setPressIndexClockForTests(on); oldHours = true
      const w = page('VIX', '60', { ext: false })
      await w.answered(et(THU, 16, 40))
      expect(drawn(w), 'NON-VACUITY: no first half hour').toEqual(hours(THU, 0, 6))
      seen.push([await w.looks(et(THU, 17, 30)), await w.looks(et(THU, 20, 0)), await w.looks(et(FRI, 4, 30))])
      oldHours = false
      await w.pressed(et(FRI, 4, 31))
      expect(drawn(w)).toEqual(hours(THU, 30, 7))
      if (on) expect([await w.looks(et(FRI, 9, 0)), w.asked()], '...and is judged (asked: the newest rows, then all of the new series)').toEqual([YES, 3])
      w.end()
    }
    expect(seen[0]).toEqual(seen[1])
  })
  it('in the session, from the open: shown while its source has nothing newer, asked once a candle is finished there', async () => {
    const w = page('VIX', '60', { ext: false })
    await w.answered(et(THU, 11, 0, 30))
    expect([drawn(w), w.held().developing?.t]).toEqual([[et(THU, 9, 30), et(THU, 10, 30)], et(THU, 10, 30)])
    expect((await w.looks(et(THU, 11, 44, 50)))[0]).toBe(true)
    expect((await w.looks(et(THU, 11, 45, 10)))[0]).toBe(false)
    expect(await w.pressed(et(THU, 11, 46)), 'one answer').toBe(1)
    expect((await w.looks(et(THU, 11, 50)))[0], 'and shown again').toBe(true)
    w.end()
  })
})
