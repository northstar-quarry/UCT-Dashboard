// THE EXTENDED 1h CHART AND THE HOURS THAT CLOSED SINCE ITS COPY WAS READ (2026-12-30, `uct.press.extHour`). Its candles are the
// clock's hours, 04:00 to 20:00 ET (17:00 on a half day). Every other intraday chart's copy is counted against the clock before a
// switch shows it; this one's was not, so one read at 10:05 was shown at 13:05 with three closed candles missing.
//   EH1 a copy read three hours earlier the same day is not shown as it is: before the open, in regular hours, after the close,
//       past the extended close, on a half day. CONTROL: 30 and 5 minutes
//   EH4 one that holds every closed hour is shown in both halves of the hour (counted from 09:30 it would lack "10:30" at 11:40)
//   EH5 the swap to a hidden chart (`savedHold`): held once an hour ended after its last answer; one answered in this hour is not
//       questioned, whatever traded, but for its first seconds (the server may not have stored the hour yet); the other
//       timeframes only with the value 'all'
//   EH6 off, and under the server's kill: every rule as before
//   EH7 the rows ahead are asked again when an hour of the clock ends, not at half past
//   EH8 a copy shown short reads UPDATING until it holds the hour it lacked, an hour of the clock
//   EH9 the forming candle of a copy read before its hour ended is not that hour's closed one; one written after the end is
//   EH10 a name that did not trade: the stream's word (its frames, or the server's no-trade statement on it) counts, on the
//       clock's hours; a frame since, or a statement that stops short of the newest closed hour's end, does not
//   EH11 the other readers of the hour: a timeframe press (`tailWarmed`), the shown ticker's other timeframes (`keepTails`),
//       and why a chart's newest candle is missing (`newestBarWhy`)
// (the real chart: components/StockChart.extHour.test.jsx EH2, EH3; the count itself: utils/marketSession.extendedHour.test.js)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, STATUS } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, answerOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended } from '../../utils/viewSession'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressExtHourForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20', WED = '2026-11-25', HALF = '2026-11-27'
const KILL = 'uct_chart_speed'

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers(); setViewShowExtended(false); __setPressExtHourForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** One page. `trades`: sym -> its trades; `ext`: its view shows extended hours. */
function world({ ext = true, trades, start }) {
  vi.setSystemTime(start * 1000)
  setViewShowExtended(ext)
  const asked = []
  const server = { opts: {} }
  const request = async (url) => {
    const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url))
    if (!m) throw new Error('not in this rail')
    asked.push(m[1])
    if (server.opts.down) throw new Error('down')
    return answerOf(m[1], trades[m[1]], m[2] === '60' && /session=eth/.test(url) ? '60e' : m[2], Math.floor(Date.now() / 1000), server.opts)
  }
  const store = createBarStore({
    request, stream: fakeStream(), pushEnabled: () => false, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const word = { state: null, proof: null }   // (what the push stream says of every name)
  const live = { ...store.live, pushState: () => word.state, pushProof: () => word.proof }
  const pf = createPrefetch({ store: { ...store, live }, tickerMeta: () => {}, extended: () => ext, random: () => 0 })
  const w = {
    store, pf, asked, server, word,
    held: (sym, tf) => store.peek(keyOf({ sym, tf, session: ext ? 'eth' : 'rth' })),
    step: (ms) => vi.advanceTimersByTimeAsync(ms),
    go: (to) => w.step(Math.max(0, to * 1000 - Date.now())),
    /** A list's warm of these names is answered at `at`: never the switch's own ask. */
    async answered(syms, tf, at, opts = {}) {
      await w.go(at)
      server.opts = opts
      const names = [].concat(syms)
      pf.prefetch(names.map((sym) => keyOf({ sym, tf, session: ext ? 'eth' : 'rth' })), { priority: 'urgent' })
      await w.step(20)
      for (const sym of names) expect(w.held(sym, tf)?.restSeen, `the server answered ${sym}`).toBe(true)
      return w.held(names[0], tf)
    },
    /** The switch asks for (sym, tf) at `at`, and is answered. */
    async pressed(sym, tf, at, opts = {}) {
      await w.go(at)
      server.opts = opts
      const n = asked.length
      let done = false
      pf.prepareForDisplay(sym, tf, { showExtended: ext }).then(() => { done = true })
      await w.step(8_000)
      expect([done, asked.length > n], 'NON-VACUITY: it asked, and went on').toEqual([true, true])
    },
    /** Shown by a press at once: by the switch, and by a swap to the hidden chart. */
    shows: (sym, tf) => pf.peekDisplayable(sym, tf, { showExtended: ext }),
    swaps: (sym, tf) => pf.savedHold(sym, tf, { showExtended: ext }) === null,
  }
  return w
}

/** A name that trades every minute of both days' extended hours. */
const busy = (day, before, close = [19, 59]) => [...steady(et(before, 4, 0), et(before, 19, 59)), ...steady(et(day, 4, 0), et(day, ...close))]
/** The same, but its trades of `day` end at `last`. */
const quietSince = (...last) => busy(FRI, THU).filter(([t]) => t <= et(FRI, ...last))
const page = (o = {}) => world({ trades: { QQ: busy(FRI, THU) }, start: et(FRI, 3, 50), ...o })

describe.each([
  ['before the open', FRI, THU, [5, 5], [8, 5, 20], [19, 59]],
  ['in regular hours', FRI, THU, [10, 5], [13, 5, 20], [19, 59]],
  ['after the close', FRI, THU, [16, 5], [19, 5, 20], [19, 59]],
  ['read before the extended close, pressed after it', FRI, THU, [17, 5], [20, 30], [19, 59]],
  ['a half day, after its close', HALF, WED, [13, 5], [16, 5, 20], [16, 59]],
])('EH1 a copy read three hours earlier the same day, %s', (_, day, before, read, pressed, close) => {
  it.each(['60', '30', '5'])('the %s-minute chart with extended hours is not shown as it is', async (tf) => {
    const trades = busy(day, before, close)
    const w = world({ trades: { QQ: trades }, start: et(day, 3, 50) })
    const newest = (await w.answered('QQ', tf, et(day, ...read))).bars.at(-1).t
    expect(w.shows('QQ', tf), 'CONTROL: shown at once right after its answer').toBe(true)
    await w.go(et(day, ...pressed))
    expect(w.held('QQ', tf).bars.at(-1).t, 'NON-VACUITY: nobody asked again').toBe(newest)
    const missing = answerOf('QQ', trades, tf === '60' ? '60e' : tf, Math.floor(Date.now() / 1000)).bars.filter((b) => b.t > newest).length
    expect(missing, 'NON-VACUITY: closed candles the copy lacks').toBeGreaterThanOrEqual(3)
    expect(w.shows('QQ', tf), `shown at once with ${missing} closed candles missing`).toBe(false)
    w.store.dispose()
  })
})

describe('EH4 a copy that holds every closed hour', () => {
  it.each([5, 9, 10, 13, 15, 16, 19])('read just after %i:00 is shown until the next hour ends, not after', async (h) => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, h, 0, 30))
    for (const m of [10, 29, 31, 45, 59]) { await w.go(et(FRI, h, m)); expect([h, m, w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([h, m, true, true]) }
    await w.go(et(FRI, h + 1, 0, 20))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')], 'one closed candle short').toEqual([false, false])
    w.store.dispose()
  })
})

describe('EH5 the swap to a hidden chart', () => {
  it('a name without a trade in the hour that closed: not questioned when it was answered in this hour, asked the clock after it', async () => {
    const w = page({ trades: { QQ: quietSince(9, 20) } })
    await w.answered('QQ', '60', et(FRI, 11, 0, 30))
    await w.go(et(FRI, 11, 20))
    expect(w.shows('QQ', '60'), 'CONTROL: the switch waits for its own answer, as on every other timeframe').toBe(false)
    expect(w.swaps('QQ', '60')).toBe(true)
    await w.go(et(FRI, 12, 0, 20))
    expect(w.swaps('QQ', '60'), 'the 11:00 candle may be missing').toBe(false)
    w.store.dispose()
  })
  it.each([
    ['in the first seconds after the hour ended', [11, 0, 5], [11, 20], false], ['...past them', [11, 0, 9], [11, 20], true],
    ['...of the last hour of the day, long after it', [20, 0, 5], [22, 5], false], ['...past them', [20, 0, 9], [22, 5], true],
  ])('answered %s, the hour not in it: %s', async (_, read, press, shown) => {
    const w = page({ trades: { QQ: quietSince(9, 20) } })
    await w.answered('QQ', '60', et(FRI, ...read), { proofLag: 7200 })
    await w.go(et(FRI, ...press))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([false, shown])
    w.store.dispose()
  })
  it('past the extended close: an answer from before it is asked the clock, one after it is not', async () => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, 17, 5))
    await w.go(et(FRI, 20, 30))
    expect(w.swaps('QQ', '60')).toBe(false)
    await w.pressed('QQ', '60', et(FRI, 20, 31))
    await w.go(et(FRI, 22, 40))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([true, true])
    w.store.dispose()
  })
  it.each([['60', false], ['30', true], ['15', true], ['5', true], ['1', true]])('%s minutes (extended hours: %s): as before, unless the value is all', async (tf, ext) => {
    const w = page({ ext })
    await w.answered('QQ', tf, et(FRI, 10, 5))
    await w.go(et(FRI, 13, 5, 20))
    expect([w.shows('QQ', tf), w.swaps('QQ', tf)], 'NON-VACUITY: the switch itself refuses it').toEqual([false, true])
    __setPressExtHourForTests('all')
    expect(w.swaps('QQ', tf)).toBe(false)
    await w.pressed('QQ', tf, et(FRI, 13, 6))
    expect(w.swaps('QQ', tf), 'answered since').toBe(true)
    w.store.dispose()
  })
  it('all: a daily chart is not questioned', async () => {
    __setPressExtHourForTests('all')
    const w = page()
    expect(w.pf.savedHold('QQ', 'D', { showExtended: true })).toBe(null)
    w.store.dispose()
  })
})

describe('EH6 off', () => {
  it.each([['the browser\'s or the build\'s 0', () => __setPressExtHourForTests('0')], ['the server\'s kill, over all', () => {
    __setPressExtHourForTests('all'); document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests()
  }]])('%s: a copy hours old is shown as before, by both doors', async (_, off) => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, 10, 5))
    await w.go(et(FRI, 13, 5, 20))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')], 'CONTROL: on').toEqual([false, false])
    off()
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([true, true])
    w.store.dispose()
  })
})

describe('EH7 the rows ahead', () => {
  it.each([['an hour of the clock ends', [10, 58, 50], ['AAA', 'BBB', 'DDD']], ['half past', [11, 28, 50], []]])('%s: the rows asked again', async (_, from, again) => {
    const names = ['AAA', 'BBB', 'CCC', 'DDD']
    const w = page({ trades: Object.fromEntries(names.map((n) => [n, busy(FRI, THU)])) })
    await w.answered(names, '60', et(FRI, ...from))
    const hold = w.pf.createNeighborHold()
    for (const selected of ['S1', 'S2']) hold.set(names, '60', { tail: ['AAA', 'BBB', 'DDD'], selected })
    await w.step(100)
    const n = w.asked.length
    await w.step(90_000)
    expect(w.asked.slice(n).sort()).toEqual(again)
    expect(names.map((s) => w.shows(s, '60')), 'CCC is not one of them').toEqual([true, true, !again.length, true])
    hold.clear()
    w.store.dispose()
  })
})

describe('EH8 a copy shown short', () => {
  it('reads UPDATING until it holds the hour it lacked', async () => {
    const w = page()
    const { bars } = await w.answered('QQ', '60', et(FRI, 10, 5))
    await w.pressed('QQ', '60', et(FRI, 11, 0, 5), { over: { bars } })   // (the server has not stored the 10:00 hour)
    expect(w.held('QQ', '60').bars.at(-1).t, 'NON-VACUITY: it is short').toBe(et(FRI, 9))
    expect([w.held('QQ', '60').status, w.held('QQ', '60').awaitingClosed]).toEqual([STATUS.UPDATING, et(FRI, 10)])
    await w.pressed('QQ', '60', et(FRI, 11, 42))
    expect([w.held('QQ', '60').status, w.held('QQ', '60').bars.at(-1).t]).toEqual([STATUS.CURRENT, et(FRI, 10)])
    w.store.dispose()
  })
})

/** The rows of QQ's answer at `at`. */
const rowsAt = (at, trades = busy(FRI, THU)) => answerOf('QQ', trades, '60e', at).bars
const formingAt = (h, at) => ({ t: et(FRI, h), o: 10, h: 10.5, l: 9.9, c: 10.2, v: 900, rev: at * 1000 })

describe('EH9 a copy whose newest hour is its forming candle', () => {
  it.each([['read before the hour ended', [10, 58], false], ['written after it', [11, 0, 5], true]])('%s', async (_, read, whole) => {
    const w = page()
    const at = et(FRI, ...read)
    await w.answered('QQ', '60', at, { over: { bars: rowsAt(et(FRI, 10, 5)), developing: formingAt(10, at) } })
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')], 'CONTROL: then').toEqual([true, true])
    await w.go(et(FRI, 11, 0, 20))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([whole, whole])
    w.store.dispose()
  })
})

describe('EH10 a name that did not trade since', () => {
  const T = (...x) => et(FRI, ...x) * 1000
  it.each([
    ['frames without a break since before the first hour it lacks', { state: { since: T(9, 59), lastBarT: null } }, true],
    ['...one of them for a later hour', { state: { since: T(9, 59), lastBarT: T(11, 40) } }, false],
    ['...or only since that hour began to run', { state: { since: T(10, 10), lastBarT: null } }, false],
    ['the server\'s word through the newest closed hour', { proof: { since: T(9, 59), through: T(12, 19), lastBarT: null } }, true],
    ['...a word that stops short of its end', { proof: { since: T(9, 59), through: T(11, 45), lastBarT: null } }, false],
  ])('%s', async (_, word, shown) => {
    const w = page({ trades: { QQ: quietSince(9, 20) } })
    await w.answered('QQ', '60', et(FRI, 10, 5), { proofLag: 3600 })
    await w.go(et(FRI, 12, 20))
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')], 'CONTROL: without a word').toEqual([false, false])
    Object.assign(w.word, word)
    expect([w.shows('QQ', '60'), w.swaps('QQ', '60')]).toEqual([shown, shown])
    expect(w.pf.edgeSettled('QQ_60e', { showExtended: true })).toBe(shown && word.state ? 'live' : null)
    w.store.dispose()
  })
})

describe('EH11 the other readers of the hour', () => {
  it('the server\'s word on the stream, begun after the hour its own proof reached into', async () => {
    const w = page({ trades: { QQ: quietSince(9, 20) } })
    await w.answered('QQ', '60', et(FRI, 12, 5))                    // (proven through 12:04:30: only 12:00 can be missing)
    await w.go(et(FRI, 13, 0, 20))
    expect(w.shows('QQ', '60'), 'CONTROL: without a word').toBe(false)
    w.word.proof = { since: et(FRI, 11, 50) * 1000, through: et(FRI, 13) * 1000, lastBarT: null }
    expect(w.shows('QQ', '60')).toBe(true)
    w.store.dispose()
  })
  it('a row ahead whose request failed is asked once an hour of the clock', async () => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, 10, 5))
    const warm = async (...at) => { await w.go(et(FRI, ...at)); const n = w.asked.length; w.pf.prefetchBars(['QQ'], '60', { urgent: true }); await w.step(1000); return w.asked.length - n }
    w.server.opts = { down: true }
    expect([await warm(11, 5), await warm(11, 25), await warm(11, 35), await warm(12, 5)]).toEqual([1, 0, 0, 1])
    w.store.dispose()
  })
  it('why the newest hour is missing: a name that trades every hour, and the server is late', async () => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, 11, 0, 10), { over: { bars: rowsAt(et(FRI, 10, 5)) } })
    expect(w.pf.newestBarWhy('QQ', '60', { showExtended: true })).toBe('active')
    w.store.dispose()
  })
  it('a timeframe press just past half past: a copy answered seconds ago is proof enough', async () => {
    const w = page()
    const at = et(FRI, 11, 29, 58)
    await w.answered('QQ', '60', at, { over: { developing: formingAt(11, at) } })
    await w.go(et(FRI, 11, 30, 4))
    expect(w.pf.tailWarmed('QQ', '60', { showExtended: true })).toBe(true)
    w.store.dispose()
  })
  it.each([['an hour of the clock ended', [10, 58, 50], 1], ['half past', [11, 28, 50], 0]])('the shown ticker\'s 1h chart is asked again after %s', async (_, from, asks) => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, ...from), { over: { developing: formingAt(from[0], et(FRI, ...from)) } })
    w.pf.keepTails('QQ', ['60'], { showExtended: true })
    await w.step(1000)
    const n = w.asked.length
    await w.step(100_000)
    expect(w.asked.length - n).toBe(asks)
    w.store.dispose()
  })
  it('nothing is missing from a whole copy in the second half of an hour', async () => {
    const w = page()
    await w.answered('QQ', '60', et(FRI, 11, 39, 50))
    await w.answered('QQ', '30', et(FRI, 11, 39, 55))
    const why = (tf) => w.pf.newestBarWhy('QQ', tf, { showExtended: true })
    expect(why('60')).toBe(why('30'))
    w.store.dispose()
  })
})
