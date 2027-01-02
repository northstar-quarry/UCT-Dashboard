// (2027-01-02) The running candle of an index whose answers carry its live price (`live_as_of`, api/services/index_live.py `fold`). The server
// makes it anew for every answer: first of the live prices alone, and once Yahoo's own candle has come, of that one and the prices after it.
// Merged by the rule of a stream, the first live price stood as its open, and a wick the server had taken back stood too, until the candle was
// over (an hour on 60m). A candle without a live price in it, one a trade touched on this page, a coin's and a stock's merge as they did before.
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'

const utc = (...d) => Date.UTC(...d) / 1000
const T = utc(2026, 11, 30, 15, 30)                              // Wednesday 2026-12-30 10:30 in New York: a candle of every size begins
const START = { D: utc(2026, 11, 30), W: utc(2026, 11, 28), M: utc(2026, 11, 1) }
const TFS = ['1', '5', '15', '30', '60', 'D', 'W', 'M']
const startOf = (tf) => START[tf] ?? T
const ctx = (sec) => ({ nowMs: sec * 1000, streamLive: false })
const list = (b) => b && [b.o, b.h, b.l, b.c, b.v]

/** The state after an answer given `s` seconds into 10:30: the closed rows, and the running candle `b` with its prices as of a second ago. */
function answered(state, b, s, { live = true, rows = [], rev = (T + s) * 1000, type = 'rest-full', t = startOf(state.tf), now = T + s } = {}) {
  const dev = { t, ...b }
  const payload = {
    ticker: state.sym, tf: state.tf, contract: 1, grid: START[state.tf] ? 'plain' : state.tf === '60' ? 'rth-tv' : 'eth-clock', session: START[state.tf] ? null : 'rth',
    series_rev: null, history_rev: null, verified_through: null, sealed_through: null, complete_through: null, refresh_state: 'fresh', refreshed_at: T - 60,
    bars: [...rows, dev], newest_bar_is_forming: true, developing: { ...dev, rev },
    ...(live ? { live_source: 'FMP', live_as_of: T + s - 1, provisional_from: t, live_poll_ms: 2000 } : {}),
  }
  return reduce(state, { type, key: state.key, payload, ...(type === 'rest-delta' ? { since: t - 3600 } : {}) }, ctx(now))
}
const fresh = (sym, tf) => initialState(keyOf({ sym, tf }), ctx(T))

// the live prices alone (the first one, and a wrong one of 0.6 % as the high); then Yahoo's candle with the prices after it; then the next answer
const ALONE = { o: 6890.11, h: 6931.4, l: 6888.02, c: 6892.5, v: 0 }
const WITH = { o: 6892.37, h: 6899.05, l: 6889.9, c: 6897.25, v: 300 }
const NEXT = { o: 6892.37, h: 6899.05, l: 6887.4, c: 6887.6, v: 300 }
const merged = (a, b) => [a.o, Math.max(a.h, b.h), Math.min(a.l, b.l), b.c, Math.max(a.v, b.v)]

describe('the running candle of an index with a live price', () => {
  it.each(TFS)('%s: as the newest answer gives it, the open and the wicks too', (tf) => {
    for (const sym of ['SPX', 'RUT', 'VIX']) {
      let s = answered(fresh(sym, tf), ALONE, 5)
      expect(list(s.developing), 'NON-VACUITY: what the first answer said').toEqual(list(ALONE))
      s = answered(s, WITH, 40, { type: START[tf] ? 'rest-full' : 'rest-delta' })
      expect(list(s.developing), sym).toEqual(list(WITH))
      s = answered(s, NEXT, 42)
      expect(list(s.developing)).toEqual(list(NEXT))
      expect([s.developing.t, s.bars.length]).toEqual([startOf(tf), 0])
    }
  })

  it('an answer without a live price merges as before (it may be the older candle), and the next one with it puts that right', () => {
    let s = answered(answered(fresh('SPX', '5'), ALONE, 5), WITH, 40, { live: false })
    expect(list(s.developing)).toEqual(merged(ALONE, WITH))
    s = answered(s, WITH, 42)
    expect(list(s.developing)).toEqual(list(WITH))
  })

  it('an answer given before the one held changes nothing, nor does the same one again', () => {
    const s = answered(answered(fresh('SPX', '5'), NEXT, 36), WITH, 40)
    for (const at of [34, 38, 40]) expect(answered(s, ALONE, 41, { rev: (T + at) * 1000 }).developing, `${at}`).toBe(s.developing)
  })

  it('one without prices changes nothing', () => {
    const s = answered(fresh('SPX', '5'), WITH, 40)
    expect(list(answered(s, { o: 0, h: 0, l: 0, c: 0, v: 0 }, 42).developing)).toEqual(list(WITH))
  })

  it('the one saved in the browser is taken over as before, and the next answer stands', () => {
    const held = reduce(fresh('SPX', '5'), { type: 'idb-hit', payload: { bars: [{ t: T - 300, ...NEXT }, { t: T, ...ALONE }], forming_t: T } }, ctx(T + 20))
    expect(held.developing.src, 'NON-VACUITY: a saved one').toBe('local')
    let s = answered(held, WITH, 40)
    expect(list(s.developing)).toEqual([WITH.o, ALONE.h, ALONE.l, WITH.c, WITH.v])
    s = answered(s, WITH, 42)
    expect(list(s.developing)).toEqual(list(WITH))
  })

  it('a trade this page saw in it stays in it', () => {
    let s = answered(fresh('SPX', '5'), WITH, 40)
    s = reduce(s, { type: 'tick-fallback', event: { price: 6901.5, ts: T + 41 } }, ctx(T + 41))
    expect([s.developing.ticked, s.developing.h], 'NON-VACUITY').toEqual([true, 6901.5])
    s = answered(s, NEXT, 43)
    expect(list(s.developing)).toEqual([NEXT.o, 6901.5, NEXT.l, NEXT.c, NEXT.v])
  })

  it('...and so does the trade that began it', () => {
    let s = answered(fresh('SPX', '5'), NEXT, -2, { t: T - 300 })
    s = reduce(s, { type: 'tick-fallback', event: { price: 6901.5, ts: T + 1 } }, ctx(T + 1))
    expect([s.developing.t, s.developing.src, s.developing.o], 'NON-VACUITY').toEqual([T, 'tick', 6901.5])
    s = answered(s, WITH, 3, { rows: [{ t: T - 300, ...NEXT }] })
    expect([s.developing.t, ...list(s.developing)]).toEqual([T, WITH.o, 6901.5, WITH.l, WITH.c, WITH.v])
  })

  it('over, it is the finished candle of the same answer', () => {
    const s = answered(answered(fresh('SPX', '5'), ALONE, 200), NEXT, 302, { t: T + 300, rows: [{ t: T, ...WITH }] })
    expect([s.bars.map((b) => [b.t, ...list(b)]), list(s.developing)]).toEqual([[[T, ...list(WITH)]], list(NEXT)])
  })
})

describe('everything else merges as it did', () => {
  it.each(['5', '60', 'D'])('a coin, whose answers say `live_as_of` too, and a stock, whose do not: %s', (tf) => {
    for (const [sym, live] of [['BTCUSD', true], ['AAPL', false]]) {
      const s = answered(answered(fresh(sym, tf), ALONE, 5, { live }), WITH, 40, { live })
      expect(list(s.developing), sym).toEqual(merged(ALONE, WITH))
    }
  })
})
