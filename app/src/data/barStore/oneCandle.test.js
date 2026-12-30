// ⛔⛔ A CHART IS NEVER SHOWN AS ONE CANDLE, NOR WITH BARS MISSING INSIDE ITS VIEW (2026-12-10, production, after hours: NVDA, ORCL,
// CVS, CSCO 1h as one candle for 0.1 - 0.3 s; MRVL, NEM, SNOW, BE 1h with 8 - 60 bars missing, then added).
//   P1 (red first) a key a switch is about to show stays held while a page over its bar budget drops the rest, whoever leaves it
//   P2 (red first) a chart that leaves a key and comes back in one task finds it as it was
//   P3 (red first) a saved copy with bars missing before the live feed's candle is not current, whichever landed first
//   P4 (red first) the live feed's one candle, with no bar and no answer, is not current either: 1h, D, W, M
//   P6 (red first) the same on a timeframe both sessions share (1m - 30m), in an extended view alone: before the open and after
//      the close. A quiet name's empty buckets are not missing: the server vouched for them
//   P5 (red first) the switch waits for the server on such a copy, and shows a whole one at once (CONTROL)
//   P7 (red first, 2026-12-30) the bucket a saved copy's proof ends inside is not vouched for: P7b nor one that closed less than
//      TAIL_LAG_WINDOW_MS before the proof's end, P7c in an extended view too; P7d what the proof does cover stays covered, and an
//      answered copy is read as ever; P7e the switch; P7f the reading itself; P7g its off switch, `uct.shortProof`
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createRegistry } from './registry'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { initialState, reduce, liveGapStart, provenTo } from './reducer'
import { ACTION, STATUS, keyOf } from './types'
import { LIVE_SOON_KEY, SHORT_PROOF_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); memClear(); vi.useFakeTimers(); localStorage.setItem('barspack.version', 't') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

const px = { o: 10, h: 11, l: 9, c: 10.5, v: 100 }
const bar = (t) => ({ t, ...px })
const push = (key, sym, t) => ({ type: ACTION.PUSH_BAR, key, event: { sym, t, ...px, rev: 1 } })
const saved = (bars) => ({ type: ACTION.IDB_HIT, payload: { bars } })

describe('a key about to be shown stays held', () => {
  const NOW = (OPEN + 3600) * 1000
  const five = (n) => Array.from({ length: n }, (_, i) => bar(OPEN - (n - i) * 300))
  function reg() {
    const idles = []
    const r = createRegistry({ barBudget: 100, recentSymbols: 0, ctx: () => ({ nowMs: NOW }), idle: (fn) => idles.push(fn) })
    const hold = (sym, n) => r.dispatch(`${sym}_5`, saved(five(n)))
    return { r, hold, idle: () => { for (const fn of idles.splice(0)) fn() } }
  }

  it('P1 pinned until the switch ends, though the hidden chart on it leaves and the budget is past', () => {
    const { r, hold, idle } = reg()
    hold('NVDA', 60)
    const off = r.subscribe('NVDA_5', () => {})          // the hidden layer's chart
    const end = r.pinFor('NVDA_5', 8000)
    off(); idle()
    hold('AMD', 90)
    expect(r.peek('NVDA_5')?.depth).toBe(60)
    end()
    expect(r.peek('NVDA_5')?.depth, 'not in the task that ends the switch: its chart is still to arrive').toBe(60)
    idle()
    expect(r.has('NVDA_5')).toBe(false)
    end()
    // CONTROL: unpinned it goes, at the next landing
    hold('NVDA', 60); hold('AMD', 91)
    expect(r.has('NVDA_5')).toBe(false)
  })

  it('P1b the pin has a bound', () => {
    const { r, hold, idle } = reg()
    hold('NVDA', 60)
    r.pinFor('NVDA_5', 8000)
    vi.advanceTimersByTime(7999); idle(); hold('AMD', 90)
    expect(r.has('NVDA_5')).toBe(true)
    vi.advanceTimersByTime(2); idle()
    expect(r.has('NVDA_5')).toBe(false)
    expect(r.pinFor('GONE_5', 8000), 'a key not held is not made').toBeTypeOf('function')
    expect(r.has('GONE_5')).toBe(false)
  })

  it('P2 left and taken up again in one task: as it was', () => {
    const { r, hold, idle } = reg()
    const store = createBarStore({ registry: r, history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      request: () => new Promise(() => {}), isHidden: () => false, onVisible: () => () => {}, idle: () => {} })
    const off = store.subscribe('NVDA_5', () => {})
    hold('NVDA', 60)
    const other = store.subscribe('AMD_5', () => {})
    hold('AMD', 90)
    off()
    const back = store.subscribe('NVDA_5', () => {})
    idle()
    expect(store.peek('NVDA_5')?.depth).toBe(60)
    back(); idle()
    expect(store.peek('NVDA_5'), 'CONTROL: left for good, it goes').toBeNull()
    other()
  })
})

describe('what a copy says it is', () => {
  // Thursday 2026-12-10, 17:05 ET: the extended session, on the 1h clock grid
  const at = (d, h) => Date.UTC(2026, 11, d, h + 5) / 1000
  const ctx = { nowMs: (at(10, 17) + 300) * 1000 }          // (all the app's registry gives: never a session)
  const hours = (to) => { const out = []; for (const d of [7, 8, 9, 10]) for (let h = 4; h < 20; h++) if (at(d, h) <= to) out.push(bar(at(d, h))); return out }
  const K = keyOf({ sym: 'MRVL', tf: '60', session: 'eth' })
  const run = (key, ...actions) => actions.reduce((s, a) => reduce(s, a, ctx), initialState(key, ctx))

  it('P3 bars missing before the live candle: not current, whichever landed first', () => {
    const behind = saved(hours(at(10, 8)))
    const live = push(K, 'MRVL', at(10, 17))
    for (const s of [run(K, behind, live), run(K, live, behind)]) {
      expect(s.developing?.t, 'NON-VACUITY: the live candle').toBe(at(10, 17))
      expect(s.bars.at(-1).t).toBe(at(10, 8))
      expect(s.liveGapFrom).toBe(at(10, 9))
      expect(s.status).toBe(STATUS.PROVISIONAL)
      expect(s.deltaFrom, 'the next ask covers them').toBeLessThanOrEqual(at(10, 9))
    }
    // from the lake, days behind
    const lake = run(K, { type: ACTION.LAKE_HIT, payload: { bars: hours(at(9, 19)) } }, live)
    expect(lake.bars.length).toBeGreaterThan(40)
    expect(lake.status).toBe(STATUS.PROVISIONAL)
    // CONTROL: nothing missing
    for (const s of [run(K, saved(hours(at(10, 16))), live), run(K, live, saved(hours(at(10, 16))))]) {
      expect(s.liveGapFrom).toBe(null)
      expect(s.status).toBe(STATUS.CONTEXT)
    }
  })

  it('P3b a regular-hours 5m key: the bars missing of the session shown', () => {
    const now = { nowMs: (OPEN + 32 * 60 + 20) * 1000 }
    const K5 = keyOf({ sym: 'SNOW', tf: '5' })
    const s5 = (acts, c = now) => acts.reduce((s, a) => reduce(s, a, c), initialState(K5, c))
    const live = push(K5, 'SNOW', OPEN + 1800)
    expect(s5([live, saved(intradayRows(5, OPEN + 600, { from: OPEN - 86400 }))]).status).toBe(STATUS.PROVISIONAL)
    expect(s5([live, saved(intradayRows(5, OPEN + 1500, { from: OPEN - 86400 }))]).status).toBe(STATUS.CONTEXT)
  })

  it('P4 one live candle and nothing else is not current', () => {
    for (const [tf, t] of [['60', at(10, 17)], ['D', '2026-12-10'], ['W', '2026-12-07'], ['M', '2026-12-01']]) {
      const key = keyOf({ sym: 'NVDA', tf, ...(tf === '60' ? { session: 'eth' } : {}) })
      const s = run(key, push(key, 'NVDA', t))
      expect(s.developing, `NON-VACUITY ${tf}`).not.toBe(null)
      expect(s.bars.length).toBe(0)
      expect(s.status, tf).toBe(STATUS.PROVISIONAL)
    }
  })
})

describe('before the open and after the close, on a timeframe both sessions share', () => {
  // Thursday 2026-12-10, ET
  const et = (h, m = 0, d = 10) => Date.UTC(2026, 11, d, h + 5, m) / 1000
  const fives = (d, from, to) => { const out = []; for (let t = et(from[0], from[1], d); t <= et(to[0], to[1], d); t += 300) out.push(bar(t)); return out }
  const K = keyOf({ sym: 'CSCO', tf: '5' })
  const copy = (bars, proof = null) => ({ type: ACTION.IDB_HIT, payload: { bars, saved_at: et(17, 4) * 1000, ...(proof ? { verified_through: proof } : {}) } })
  const at1705 = (...acts) => acts.reduce((s, a) => reduce(s, a, { nowMs: (et(17, 5) + 60) * 1000 }), initialState(K, {}))
  const live = push(K, 'CSCO', et(17, 5))
  const regular = fives(10, [9, 30], [15, 55])

  it('P6 a copy ending at the close, under a live candle at 17:05', () => {
    for (const s of [at1705(copy(regular), live), at1705(live, copy(regular))]) {
      expect(s.developing?.t, 'NON-VACUITY').toBe(et(17, 5))
      expect(s.extGapFrom).toBe(et(16))
      expect(s.deltaFrom, 'the next ask covers it').toBeLessThanOrEqual(et(16))
      expect([s.liveGapFrom, s.status], 'a regular-hours view is whole').toEqual([null, STATUS.CONTEXT])
    }
    // ...a copy the server SEALED through the close: without it the next ask began at the live candle, and the hour stayed missing
    const sealed = { type: ACTION.IDB_HIT, payload: { bars: regular, cache_key: 'k', history_rev: 1, series_rev: 1, sealed_spans: [[et(9, 30), et(16)]], complete_through: et(16) } }
    for (const s of [at1705(sealed, live), at1705(live, sealed)]) expect([s.sealedSpans.length, s.deltaFrom]).toEqual([1, et(16)])
    // (the copy was SAVED at 17:04: that says nothing of what it reached; proved through the close, no more)
    expect(at1705(copy(regular, et(16)), live).extGapFrom).toBe(et(16))
  })

  it('P6b a quiet name: what the server vouched for without a bar is not missing', () => {
    const quiet = [...regular, bar(et(16, 20)), bar(et(16, 45))]          // two trades after the close, the newest 20 minutes ago
    expect(at1705(copy(quiet, et(17, 5) + 10), live).extGapFrom, 'vouched for to 17:05:10').toBe(null)
    expect(at1705(live, copy(quiet, et(17, 5) + 10)).extGapFrom).toBe(null)
    expect(at1705(copy(quiet, et(17, 2)), live).extGapFrom, 'to 17:02: a trade after it is not known').toBe(et(17, 0))
    expect(at1705(copy(quiet, et(16, 50)), live).extGapFrom, 'to 16:50: 16:50 on is not known').toBe(et(16, 50))
    expect(at1705(copy(quiet), live).extGapFrom, 'not vouched for').toBe(et(16, 50))
    expect(at1705(copy([...quiet, bar(et(17, 0))]), live).extGapFrom, 'nothing between').toBe(null)
  })

  it('P6c before the open; over a weekend; an answer ends it', () => {
    const Kp = keyOf({ sym: 'CSCO', tf: '15' })
    const mon = et(8, 0, 14)
    const on = (...acts) => acts.reduce((s, a) => reduce(s, a, { nowMs: (mon + 60) * 1000 }), initialState(Kp, {}))
    const fri = copy([bar(et(15, 30, 11)), bar(et(15, 45, 11)), bar(et(19, 45, 11))])
    expect(on(fri, push(Kp, 'CSCO', mon)).extGapFrom).toBe(et(4, 0, 14))
    expect(on(copy([bar(et(19, 45, 11)), bar(et(7, 45, 14))]), push(Kp, 'CSCO', mon)).extGapFrom).toBe(null)
    const answered = at1705(copy(regular), live, { type: ACTION.REST_FULL, key: K, payload: { ticker: 'CSCO', tf: '5', bars: regular } })
    expect(answered.restSeen).toBe(true)
    expect(answered.extGapFrom).toBe(null)
    // crypto trades all night and has no such session; the 1h extended key has its own
    const Kc = keyOf({ sym: 'BTC-USD', tf: '5' })
    expect([copy(regular), push(Kc, 'BTC-USD', et(17, 5))].reduce((s, a) => reduce(s, a, { nowMs: et(17, 6) * 1000 }), initialState(Kc, {})).extGapFrom).toBe(null)
  })

  it('P6d the switch: an extended view waits for the server, a regular one does not; and the warm asks for it', async () => {
    const run = async (sym, showExtended, rows, proof = null) => {
      vi.setSystemTime((et(17, 5) + 60) * 1000)
      const server = installFakeBarsServer()
      const store = createBarStore({ history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
        isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
      const pf = createPrefetch({ store, tickerMeta: () => {} })
      const key = keyOf({ sym, tf: '5' })
      store.registry.dispatch(key, copy([...fives(9, [4, 0], [19, 55]), ...rows], proof))
      store.registry.dispatch(key, push(key, sym, et(17, 5)))
      const shows = pf.peekDisplayable(sym, '5', { showExtended })
      let out = null
      pf.prepareForDisplay(sym, '5', { showExtended }).then((r) => { out = r })
      await vi.advanceTimersByTimeAsync(900)
      const before = out
      await server.drain()
      await vi.advanceTimersByTimeAsync(100)
      return { shows, before, after: out, asked: server.calls.length }
    }
    const morning = fives(10, [4, 0], [15, 55])
    const ext = await run('GAPX', true, morning)
    expect([ext.shows, ext.before], 'an hour short').toEqual([false, null])
    expect(ext.after).not.toBe(null)
    const rth = await run('GAPR', false, morning)
    expect(rth.shows, 'a regular-hours view').toBe(true)
    const whole = await run('WHOX', true, [...morning, ...fives(10, [16, 0], [17, 0])])
    expect(whole.shows, 'CONTROL').toBe(true)
    const quiet = await run('QUIX', true, [...morning, bar(et(16, 20))], et(17, 5) + 10)
    expect(quiet.shows, 'a quiet name, vouched for to 17:05:10').toBe(true)
    const into = await run('QUIY', true, [...morning, bar(et(16, 20))], et(17, 2))
    expect([into.shows, into.before], 'to 17:02: the server first').toEqual([false, null])
    expect(into.after).not.toBe(null)
  })
})

describe('a copy saved in the middle of the bucket before the live candle (2026-12-30)', () => {
  // Thursday 2026-12-10, ET. A saved copy keeps no forming candle, and its proof ends at the moment its answer was proven to: one
  // of 10:03 ends with 9:55. Taken up again at 10:06, the stream's 10:05 candle landed on it (its own answer over a second late).
  const et = (h, m = 0, s = 0) => Date.UTC(2026, 11, 10, h + 5, m, s) / 1000
  const rows = (tf, to, from = et(9, 30)) => { const out = []; for (let t = from; t <= to; t += tf * 60) out.push(bar(t)); return out }
  const held = (bars, proof) => ({ type: ACTION.IDB_HIT, payload: { bars, saved_at: proof * 1000, verified_through: proof } })
  const both = (tf, copy, at) => {
    const key = keyOf({ sym: 'NVDA', tf }), live = push(key, 'NVDA', at)
    return [[copy, live], [live, copy]].map((acts) => acts.reduce((s, a) => reduce(s, a, { nowMs: (at + 60) * 1000 }), initialState(key, {})))
  }

  it('P7 the 10:00 candle may be missing, whichever landed first', () => {
    for (const s of both('5', held(rows(5, et(9, 55)), et(10, 3)), et(10, 5))) {
      expect([s.bars.at(-1).t, s.developing?.t], 'NON-VACUITY: no 10:00 candle under the live one').toEqual([et(9, 55), et(10, 5)])
      expect(s.liveGapFrom).toBe(et(10, 0))
      expect(s.status, 'not whole').toBe(STATUS.PROVISIONAL)
      expect(s.deltaFrom, 'the next ask covers it').toBeLessThanOrEqual(et(10, 0))
    }
  })

  it('P7b nor is a minute that closed just before the proof was stamped', () => {
    // stamped 3 s after 10:04, before the server had stored 10:03
    for (const s of both('1', held(rows(1, et(10, 2)), et(10, 4, 3)), et(10, 5))) expect(s.liveGapFrom).toBe(et(10, 3))
    // (10:03 stored: only 10:04, which the proof ends inside)
    for (const s of both('1', held(rows(1, et(10, 3)), et(10, 4, 3)), et(10, 5))) expect(s.liveGapFrom).toBe(et(10, 4))
  })

  it('P7c the same after the close, for the view that draws those hours', () => {
    for (const s of both('5', held(rows(5, et(16, 55)), et(17, 3)), et(17, 5))) {
      expect(s.extGapFrom).toBe(et(17, 0))
      expect([s.liveGapFrom, s.status], 'a regular-hours view is whole').toEqual([null, STATUS.CONTEXT])
    }
  })

  it('P7d what the proof covers is empty, not missing; and a copy the server has answered for is read as ever', () => {
    // a thin name, last traded in 9:50, proven to 10:05:10
    for (const s of both('5', held(rows(5, et(9, 50)), et(10, 5, 10)), et(10, 5))) expect([s.liveGapFrom, s.status]).toEqual([null, STATUS.CONTEXT])
    // nothing between the copy and the live candle
    for (const s of both('5', held(rows(5, et(10, 0)), et(10, 5, 1)), et(10, 5))) expect([s.liveGapFrom, s.status]).toEqual([null, STATUS.CONTEXT])
    // the same copy as P7's, but an answer of this page: the stream has carried it on since, and it is read by its proof as it stands
    const key = keyOf({ sym: 'NVDA', tf: '5' })
    const answered = [{ type: ACTION.REST_FULL, key, payload: { ticker: 'NVDA', tf: '5', bars: rows(5, et(9, 55)), verified_through: et(10, 3), tail_status: 'verified' } }, push(key, 'NVDA', et(10, 5))]
      .reduce((s, a) => reduce(s, a, { nowMs: et(10, 6) * 1000 }), initialState(key, {}))
    expect([answered.restSeen, answered.developing?.t, answered.liveGapFrom]).toEqual([true, et(10, 5), null])
  })

  it('P7e the switch waits for the server on it', async () => {
    const run = async (sym, to, proof) => {
      vi.setSystemTime(et(10, 6) * 1000)
      const server = installFakeBarsServer()
      const store = createBarStore({ history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
        isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
      const pf = createPrefetch({ store, tickerMeta: () => {} })
      const key = keyOf({ sym, tf: '5' })
      store.registry.dispatch(key, held([...rows(5, et(15, 55) - 86400, et(9, 30) - 86400), ...rows(5, to)], proof))
      store.registry.dispatch(key, push(key, sym, et(10, 5)))
      const shows = pf.peekDisplayable(sym, '5')
      let out = null
      pf.prepareForDisplay(sym, '5').then((r) => { out = r })
      await vi.advanceTimersByTimeAsync(900)
      const before = out
      await server.drain()
      await vi.advanceTimersByTimeAsync(100)
      return { shows, before, after: out }
    }
    const short = await run('MIDX', et(9, 55), et(10, 3))
    expect([short.shows, short.before], 'a candle short').toEqual([false, null])
    expect(short.after).toBe('current')
    expect((await run('WHOX', et(10, 0), et(10, 5, 1))).shows, 'CONTROL').toBe(true)
  })

  it('P7f how far a proof is sure to reach: to the start of the bucket it ends inside, and nowhere on a tail the server could not verify', () => {
    const to = (verifiedThrough, tailStatus = 'verified') => provenTo({ key: keyOf({ sym: 'NVDA', tf: '5' }), sym: 'NVDA', tf: '5', tailStatus, verifiedThrough })
    expect([to(et(10, 3)), to(et(10, 5, 3)), to(et(10, 5, 10))]).toEqual([et(10, 0), et(10, 0), et(10, 5)])
    expect([to(et(10, 5, 10), 'unverified'), to(null)]).toEqual([null, null])
    expect(to(et(10, 5, 10), null), 'a saved copy hands over a proof only when its tail was verified (persist)').toBe(et(10, 5))
  })

  it('P7g `uct.shortProof` = 0, or the early joining off as a whole: every copy is read by its proof as it stands, as before', () => {
    const P7 = () => both('5', held(rows(5, et(9, 55)), et(10, 3)), et(10, 5)).map((s) => [s.developing?.t, s.liveGapFrom, s.status])
    for (const key of [SHORT_PROOF_KEY, LIVE_SOON_KEY]) {
      localStorage.setItem(key, '0'); __resetLiveSoonForTests()
      try { for (const got of P7()) expect(got, key).toEqual([et(10, 5), null, STATUS.CONTEXT]) } finally { localStorage.removeItem(key); __resetLiveSoonForTests() }
    }
    for (const got of P7()) expect(got, 'CONTROL: on').toEqual([et(10, 5), et(10, 0), STATUS.PROVISIONAL])
  })
})

describe('the walk to the first missing bucket', () => {
  it('steps over closed days and hours, to the same answer', () => {
    const et = (mo, d, h, m = 0) => Date.UTC(2026, mo, d, h + 5, m) / 1000   // (EST)
    const K = keyOf({ sym: 'CSCO', tf: '1' })
    const gap = (from, to, session) => liveGapStart(initialState(K, {}), from, to, session)
    expect(gap(et(11, 11, 15, 59), et(11, 14, 9, 35), 'rth'), 'Friday close to Monday').toBe(et(11, 14, 9, 30))
    expect(gap(et(11, 11, 15, 59), et(11, 14, 9, 30), 'rth')).toBe(null)
    expect(gap(et(11, 11, 19, 59), et(11, 14, 4, 5), 'eth')).toBe(et(11, 14, 4))
    expect(gap(et(11, 11, 19, 59), et(11, 14, 4, 0), 'eth')).toBe(null)
    expect(gap(et(11, 11, 15, 59), et(11, 14, 4, 5), 'eth')).toBe(et(11, 11, 16))
    expect(gap(et(10, 27, 12, 59), et(10, 30, 9, 31), 'rth'), 'a half day').toBe(et(10, 30, 9, 30))
    expect(gap(et(10, 25, 15, 59), et(10, 27, 9, 31), 'rth'), 'Thanksgiving').toBe(et(10, 27, 9, 30))
    // the clocks going back (2026-11-01), and forward (2027-03-14)
    const edt = (y, mo, d, h, m = 0) => Date.UTC(y, mo, d, h + 4, m) / 1000
    expect(gap(edt(2026, 9, 30, 19, 59), et(10, 2, 4, 5), 'eth')).toBe(et(10, 2, 4))
    expect(gap(Date.UTC(2027, 2, 13, 0, 59) / 1000, edt(2027, 2, 15, 4, 5), 'eth')).toBe(edt(2027, 2, 15, 4))
  })
})

describe('the switch to such a copy', () => {
  const NOW = (OPEN + 32 * 60 + 20) * 1000   // 10:02:20 ET
  async function go(sym, to) {
    vi.setSystemTime(NOW)
    const server = installFakeBarsServer()
    const store = createBarStore({ history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
    const pf = createPrefetch({ store, tickerMeta: () => {} })
    const key = keyOf({ sym, tf: '5' })
    store.registry.dispatch(key, saved(intradayRows(5, to, { from: OPEN - 20 * 86400 })))
    store.registry.dispatch(key, push(key, sym, OPEN + 1800))
    let out = null
    pf.prepareForDisplay(sym, '5').then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(900)
    const before = out
    await server.drain()
    await vi.advanceTimersByTimeAsync(100)
    return { before, after: out, shows: pf.peekDisplayable(sym, '5') }
  }

  it('P5 waits for the server, then shows; a whole copy at once', async () => {
    const gap = await go('SNOW', OPEN + 600)
    expect(gap.before, 'four bars short').toBe(null)
    expect(gap.after).toBe('current')
    expect(gap.shows).toBe(true)
    expect((await go('WHOL', OPEN + 1500)).before, 'CONTROL').toBe('current')
  })
})
