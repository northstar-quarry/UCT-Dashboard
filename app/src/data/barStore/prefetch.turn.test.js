// THE BAR THAT CLOSED A MOMENT AGO IS NOT WAITED FOR (2026-12-30, pressSwitch `turn`; prefetch `_justTurned`). The server proves a minute
// only once the whole market's has landed (testing/turnMarket). A name pressed before that, with no newer candle of its own, was held on
// the old ticker to the switch's 4 s guard and then shown with the rows of its first answer (hooks/useSymbolHandoff.turn.test.jsx: the wait
// itself, red first).
//   T1  at the turn of every intraday timeframe, for a quiet name and for one that prints: off, refused; on, shown with its own answer
//   T2  ...with one request, and no hold in the prepare; T3 the chart reads UPDATING until the bar is in, and then the bar is there
//   T4  a copy this page was answered for before the turn: at once for TURN_HELD_MS, then only with an answer from after the turn
//   T5  the live stream's own closed candle, in before the answer or after it: part of the picture
//   N1  (never) a proof any older, no proof, the session's first bar, a session that is over, too long after the turn, an answer too old
//   N2  (never) a copy with a repair due, a gap or local rows kept; N3 a saved copy, or a device's
//   N4  who asks for bars still asks: the copy stays "behind" for a list's warms
//   K1  the switch off, and the server's kill: every rule as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, TURN_ANSWERED_MS, TURN_ANSWER_AGE_MS, TURN_HELD_MS } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady } from './testing/quietMarket'
import { turnAnswer } from './testing/turnMarket'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended } from '../../utils/viewSession'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressTurnForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const KILL = 'uct_chart_speed'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
let fakeDb, open = []
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => {
  for (const s of open.splice(0)) s.dispose()
  vi.useRealTimers(); setViewShowExtended(false); __setPressTurnForTests(null)
  document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests()
})

/** Thursday whole; on Friday a trade every `every` minutes up to `last` (kept), then one at each of `later`. */
const name = (last, { every = 1, later = [] } = {}) => [...steady(et(THU, 4), et(THU, 19, 59)), ...steady(T(4), T(...last), every), ...later.map((x) => [T(...x), 10.2])]
const QUIET = name([9, 41])                                    // nothing since 09:41
const PRINTS = name([19, 59])                                  // every minute
const SOMETIMES = PRINTS.filter(([t]) => (t / 60) % 10 !== 4)   // nine minutes of ten

/** One page and its server (answers 80 ms after the ask, or `server.ms`). */
function world({ trades = QUIET, start = T(10, 20), ext = false } = {}) {
  vi.setSystemTime(start * 1000)
  setViewShowExtended(ext)
  const server = { ms: 80, land: undefined, over: {}, at: null }   // (`at`: when its last answer landed)
  const asked = []
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url))
    if (!m) { reject(new Error('not in this rail')); return }
    asked.push({ at: Date.now(), since: /[?&]since=/.test(url) })
    const wire = m[2] === '60' && /session=eth/.test(url) ? '60e' : m[2]
    setTimeout(() => { server.at = Date.now(); resolve(turnAnswer(m[1], trades, wire, Date.now(), { land: server.land, over: server.over })) }, server.ms)
  }))
  const stream = fakeStream()
  const store = createBarStore({
    request, stream, pushEnabled: () => true, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  open.push(store)
  const peek = (key) => { const s = store.peek(key); return s && w.patch ? { ...s, ...w.patch } : s }
  const live = { ...store.live, pushState: () => w.push }
  const pf = createPrefetch({ store: { ...store, peek, live }, tickerMeta: () => {}, extended: () => ext, visible: () => true, random: () => 0, deepNeighbors: () => false })
  const key = (tf) => keyOf({ sym: 'QQ', tf, session: ext ? 'eth' : 'rth' })
  const w = {
    store, pf, stream, server, asked, key, patch: null, push: null,   // (`patch`: fields of the held copy said otherwise; `push`: what the live stream says of the name)
    held: (tf) => store.peek(key(tf)),
    step: (ms) => vi.advanceTimersByTimeAsync(ms),
    go: (sec) => vi.advanceTimersByTimeAsync(Math.max(0, Math.round(sec * 1000) - Date.now())),
    /** A list's warm, answered at `sec`: never the switch's own ask. */
    async answered(tf, sec) {
      await w.go(sec - server.ms / 1000)
      pf.prefetch([key(tf)], { priority: 'urgent' })
      await w.step(server.ms + 1)
      expect(w.held(tf)?.restSeen, 'NON-VACUITY: answered').toBe(true)
    },
    /** The switch's prepare from `sec` on; `took`: ms until it reported (null: not yet). */
    async pressed(tf, sec, ms = 90) {
      await w.go(sec)
      const t0 = Date.now(), r = { took: null, asks: () => asked.filter((a) => a.at >= t0).length }
      pf.prepareForDisplay('QQ', tf, { showExtended: ext }).then(() => { r.took = Date.now() - t0 })
      await w.step(ms)
      return r
    },
    shows: (tf) => pf.peekDisplayable('QQ', tf, { showExtended: ext }),
    why: (tf) => pf.newestBarWhy('QQ', tf, { showExtended: ext }),
    last: (tf) => { const s = store.peek(key(tf)); return Math.max(s?.bars?.at(-1)?.t ?? -Infinity, s?.developing?.t ?? -Infinity) },
  }
  return w
}
/** Both answers of the switch's rule about the held copy. */
const said = (w, tf) => [w.shows(tf), w.why(tf)]

describe('T: shown without the bar that closed a moment ago', () => {
  it.each([
    ['1', [10, 31], 'a quiet name', QUIET, false],
    ['1', [10, 31], 'one that prints every minute', PRINTS, false],
    ['1', [10, 31], 'one that prints now and then', SOMETIMES, false],
    ['1', [17, 6], 'a quiet name, extended hours', QUIET, true],
    ['5', [10, 35], 'a quiet name', QUIET, false],
    ['5', [10, 35], 'one whose only trade of the bar came in its last minute', name([9, 41], { later: [[10, 34, 20]] }), false],
    ['15', [10, 45], 'a quiet name', QUIET, false],
    ['30', [11, 0], 'a quiet name', QUIET, false],
    ['60', [11, 30], 'a quiet name', QUIET, false],
    ['60', [11, 0], 'a quiet name, extended hours', QUIET, true],
  ])('T1 %sm at %j, %s', async (tf, turn, _what, trades, ext) => {
    const rows = {}
    for (const on of [false, true]) {
      __setPressTurnForTests(on)
      const w = world({ trades, ext, start: T(...turn) - 600 })
      await w.pressed(tf, T(...turn, 2))
      expect(w.held(tf)?.restSeen, 'NON-VACUITY: answered').toBe(true)
      expect(w.held(tf).verifiedThrough, 'NON-VACUITY: proven to the last minute before the turn').toBe(T(...turn) - 60)
      expect(said(w, tf), on ? 'on' : 'off').toEqual(on ? [true, null] : [false, 'proof-short'])
      rows[on] = w.held(tf).bars.map((b) => b.t)
    }
    expect(rows.true, 'the very rows it used to wait for four seconds').toEqual(rows.false)
  })

  it.each([['one that prints every minute', PRINTS, 'active'], ['one that prints now and then', SOMETIMES, 'printing']])('T1b a proof up to the turn, the bar not stored: %s', async (_what, trades, why) => {
    for (const on of [false, true]) {
      __setPressTurnForTests(on)
      const w = world({ trades })
      w.server.over = { verified_through: T(10, 30, 32) }
      await w.pressed('1', T(10, 31, 2))
      expect(said(w, '1'), on ? 'on' : 'off').toEqual(on ? [true, null] : [false, why])
    }
  })

  it.each([['no live stream yet', null, 160], ['a live stream that joined after the turn', { since: T(10, 31, 1) * 1000, lastBarT: null }, 400]])('T2 one request and no hold: the prepare reports with its own answer (%s)', async (_what, push, old) => {
    const took = {}, asks = {}
    for (const on of [false, true]) {
      __setPressTurnForTests(on)
      const w = world()
      await w.answered('1', T(10, 30, 20))                       // (a copy from before the turn: the switch asks for its tail)
      w.push = push
      const r = await w.pressed('1', T(10, 31, 4), 1500)
      took[on] = r.took; asks[on] = r.asks()
      expect(w.asked[1].since, 'NON-VACUITY: the tail, not the page').toBe(true)
    }
    expect(took.true).toBeLessThan(100)
    expect(took.false, 'NON-VACUITY: it asked for the whole page, and held').toBeGreaterThanOrEqual(old)
    expect(asks).toEqual({ false: 2, true: 1 })
  })

  it('T3 it reads UPDATING without the bar; the bar comes when it lands', async () => {
    const w = world({ trades: PRINTS })
    await w.pressed('1', T(10, 31, 2))
    expect(w.shows('1')).toBe(true)
    expect([w.held('1').status, w.last('1')]).toEqual(['updating', T(10, 29)])
    await w.pressed('1', T(10, 31, 7))                          // (the market's minute is in: any later ask of the chart's)
    expect([w.last('1'), w.held('1').status !== 'updating', w.shows('1')]).toEqual([T(10, 30), true, true])
  })

  it('T4 a copy answered before the turn: at once for TURN_HELD_MS; after that with an answer from after the turn', async () => {
    const w = world({ trades: PRINTS })
    await w.answered('1', T(10, 30, 40))
    await w.go(T(10, 30, 59.9))
    expect(w.shows('1'), 'NON-VACUITY: current before the turn').toBe(true)
    await w.go(T(10, 31))
    expect(w.shows('1'), 'at the turn').toBe(true)
    await w.step(TURN_HELD_MS - 1)
    expect(said(w, '1'), 'just inside').toEqual([true, null])
    await w.step(1)
    expect(said(w, '1'), 'just past it').toEqual([false, 'proof-short'])
    expect(w.asked.length, 'NON-VACUITY: nothing was asked').toBe(1)
    await w.pressed('1', T(10, 31, 3))
    expect(said(w, '1'), 'its own answer').toEqual([true, null])
  })
  it('T4c the same for a quiet name of a list (a moment before the turn it was shown with the answer to the press itself only)', async () => {
    const w = world()
    await w.answered('1', T(10, 30, 40))
    await w.go(T(10, 30, 59.9))
    expect(w.shows('1')).toBe(false)
    await w.go(T(10, 31, 1))
    expect(said(w, '1')).toEqual([true, null])
  })
  it('T4b the forming candle of such a copy closes as it stands, and is put right by the next answer', async () => {
    const w = world({ trades: PRINTS })
    w.server.over = { developing: { t: T(10, 30), o: 10, h: 10.3, l: 9.9, c: 10.2, v: 40, rev: T(10, 30, 50) * 1000 } }
    await w.answered('1', T(10, 30, 50))
    w.server.over = {}
    await w.go(T(10, 31, 1))
    expect([w.shows('1'), w.last('1')]).toEqual([true, T(10, 30)])
    __setPressTurnForTests(false)
    expect(w.shows('1'), 'NON-VACUITY: refused before').toBe(false)
    __setPressTurnForTests(true)
    await w.pressed('1', T(10, 31, 7))
    expect(w.held('1').bars.find((b) => b.t === T(10, 30))?.v).toBe(100)
  })

  it.each([['before the answer', 40, 60], ['after it', 110, 30]])('T5 the stream has the closed candle %s: it is in the picture', async (_when, first, then) => {
    const w = world({ trades: PRINTS })
    await w.go(T(10, 31, 2))
    const off = w.store.subscribe(w.key('1'), () => {})          // (the chart: its request and its live stream)
    w.pf.prepareForDisplay('QQ', '1')
    await w.step(first)
    const t = T(10, 30)
    w.stream.emit('QQ', '1', { sym: 'QQ', tf: '1', rev: Date.now(), final: true, t_s: t, bar: { t: t * 1000, o: 10, h: 10.4, l: 9.9, c: 10.3, v: 90, final: true } })
    await w.step(then)
    expect(w.shows('1')).toBe(true)
    expect(w.held('1').bars.at(-1)).toMatchObject({ t, c: 10.3 })
    off()
  })
})

describe('N: what is waited for as before', () => {
  const at = async (w, tf, sec) => { await w.pressed(tf, sec); expect(w.held(tf)?.restSeen, 'NON-VACUITY: answered').toBe(true); return said(w, tf) }

  it('N1 a proof one minute older, at 1m and at 5m', async () => {
    let w = world()
    w.server.land = 65
    expect(await at(w, '1', T(10, 31, 2))).toEqual([false, 'proof-short'])
    w = world()
    w.server.land = 65
    expect(await at(w, '5', T(10, 35, 2))).toEqual([false, 'proof-short'])
  })
  it('N1b a second older is a minute older; exactly the last minute is not', async () => {
    for (const [vt, want] of [[T(10, 29, 59), [false, 'proof-short']], [T(10, 30), [true, null]]]) {
      const w = world()
      w.server.over = { verified_through: vt }
      expect(await at(w, '1', T(10, 31, 2)), String(vt)).toEqual(want)
    }
  })
  it('N1c no proof at all', async () => {
    const w = world()
    w.server.over = { verified_through: null }
    expect(await at(w, '1', T(10, 31, 2))).toEqual([false, 'no-proof'])
  })
  it.each([['1', [9, 31], [9, 32], false], ['5', [9, 35], [9, 40], false], ['60', [10, 30], [11, 30], false], ['1', [4, 1], [4, 2], true]])("N1d the session's first %sm bar (its turn %j); the next one is shown", async (tf, first, next, ext) => {
    for (const [turn, want] of [[first, false], [next, true]]) {
      const w = world({ trades: name([4, 0]).filter(([t]) => t < T(4)), ext, start: T(...turn) - 300 })
      const [shows] = await at(w, tf, T(...turn, 2))
      expect(shows, String(turn)).toBe(want)
    }
  })
  it('N1e a session that is over: the last bar of the day', async () => {
    const w = world({ start: T(15, 50) })
    expect(await at(w, '1', T(16, 0, 2))).toEqual([false, 'proof-short'])
    __setPressTurnForTests(false)
    expect(said(w, '1'), 'as with the switch off').toEqual([false, 'proof-short'])
  })
  it('N1f too long after the turn, though the answer is new', async () => {
    const w = world()
    w.server.land = 40
    expect(await at(w, '1', T(10, 31) + TURN_ANSWERED_MS / 1000 - 0.2)).toEqual([true, null])
    await w.go(T(10, 31) + TURN_ANSWERED_MS / 1000)
    expect(said(w, '1')).toEqual([false, 'proof-short'])
  })
  it('N1g an answer older than TURN_ANSWER_AGE_MS: a new one makes it new', async () => {
    const w = world()
    w.server.land = 12
    await w.pressed('1', T(10, 31, 4))
    expect(said(w, '1')).toEqual([true, null])
    await w.go(w.server.at / 1000 + TURN_ANSWER_AGE_MS / 1000)
    expect(said(w, '1'), 'at its age').toEqual([true, null])
    await w.step(1)
    expect(said(w, '1'), 'past it').toEqual([false, 'proof-short'])
    expect(await at(w, '1', T(10, 31, 6))).toEqual([true, null])
  })

  it.each([
    ['needsFull', true], ['error', { status: 500 }], ['pendingHistoryRev', 9], ['stagedRise', { skip: 1 }], ['liveGapFrom', T(10, 20)], ['extGapFrom', T(8)],
    ['localHoleFrom', T(9, 50)], ['keptFrom', T(9, 50)],
  ])('N2 a copy whose %s is set', async (field, value) => {
    const w = world()
    expect(await at(w, '1', T(10, 31, 2)), 'NON-VACUITY').toEqual([true, null])
    w.patch = { [field]: value }
    expect(w.shows('1')).toBe(false)
  })

  it('N3 a copy the server has not answered for on this page', async () => {
    const w = world(), key = w.key('1')
    await w.go(T(10, 31, 1))
    const bars = turnAnswer('QQ', PRINTS, '1', T(10, 30, 50) * 1000).bars
    w.store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { bars, cache_key: 'b1:QQ:1:eth-clock', history_rev: 1, series_rev: 900, verified_through: T(10, 30) } })
    expect(w.held('1')?.bars.length, 'NON-VACUITY: held').toBe(bars.length)
    w.patch = { status: 'context', verifiedThrough: T(10, 30), verifiedAt: T(10, 30, 50) * 1000 }   // (all an answer would say, but no answer)
    expect(said(w, '1')).toEqual([false, 'unanswered'])
  })

  it('N5 a proof in the first seconds of the minute before, without that minute\'s bar: two bars could be missing', async () => {
    const w = world({ trades: PRINTS })
    w.server.over = { verified_through: T(10, 30, 1) }            // (a heal: the minute 10:29 is proven, its bar not stored yet)
    await w.answered('1', T(10, 30, 2))
    w.server.over = {}
    await w.go(T(10, 31, 1))
    expect([w.last('1'), w.shows('1')]).toEqual([T(10, 28), false])
    await w.pressed('1', T(10, 31, 1))
    expect([w.last('1'), w.shows('1')], 'its own answer has it').toEqual([T(10, 29), true])
    const w2 = world({ trades: PRINTS })
    await w2.answered('1', T(10, 30, 6))                          // (as early, with that bar)
    await w2.go(T(10, 31, 1))
    expect([w2.last('1'), w2.shows('1')]).toEqual([T(10, 29), true])
  })

  it('N4 a list asks again for a row whose answer is from before the turn, as before', async () => {
    const w = world()
    await w.answered('1', T(10, 30, 55))
    await w.go(T(10, 31, 1))
    expect(w.shows('1'), 'NON-VACUITY: shown to a press').toBe(true)
    w.pf.prefetchBars(['QQ'], '1', { urgent: true })
    await w.step(100)
    expect(w.asked.length).toBe(2)
  })
})

describe('K: off', () => {
  it.each([['the switch', () => __setPressTurnForTests(false)], ["the server's kill", () => { document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests() }]])('K1 %s: as before', async (_what, off) => {
    off()
    const w = world()
    await w.answered('1', T(10, 30, 50))
    await w.go(T(10, 31, 1))
    expect(said(w, '1'), 'held').toEqual([false, 'proof-short'])
    const r = await w.pressed('1', T(10, 31, 2), 1500)
    expect([w.why('1'), r.asks()]).toEqual(['proof-short', 2])
  })
})
