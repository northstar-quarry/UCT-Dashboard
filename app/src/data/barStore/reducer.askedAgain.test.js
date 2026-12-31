// ⭐ A CLOSED CANDLE THE SERVER DID NOT HAVE YET IS ASKED FOR AGAIN (2026-12-30; reducer `_notVouchedFrom`).
// The server has a closed candle some seconds after it ends. A chart opened just before that gets an answer without it, and the stream
// then shows the running candle (it brings the closed one only to a chart that joins within 10 s of its end). Every row held was sealed,
// so the next requests started at the running candle: the closed one was never asked for again, the server's next proof was read as
// "nothing traded there", and the chart kept the hole (15 of 3,600 made-up presses around a candle's end, each for over 75 s).
//   A1  (red first) through the real store, 1m .. 1h: opened 11 s after a candle's end, which the server has 3 s later: it is on the chart
//       with the next request. Twice: the server proves nothing of that candle's time, or a part of it. A2 (red first) in extended hours
//   A3  (red first) the server fails until the running candle has closed too: still asked for, and there with the first answer
//   B1  no request more for it, and one row: the missing one. B2 a name that trades once in ten minutes: no row more, and from the moment
//       the proof reaches the running candle every request starts there, as before
//   C1  (red first) the start itself: the bucket the proof ends in, never one before it; at the running candle with the proof there, or
//       without any proof; C2 at a row the stream closed, as before, or (red first) at what is missing before it; C3 (red first) over a
//       night; C4 as before: a name with no row at all, and yesterday's saved copy under a live candle
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createRegistry } from './registry'
import { ACTION, keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, rowsOf, endOf } from './testing/quietMarket'
import { bucketStartUnix } from '../../components/chart/barTime'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const T = (h, m = 0, s = 0) => et(FRI, h, m, s)
const NO_IO = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
const EVERY_MINUTE = [...steady(et(THU, 9, 30), et(THU, 15, 59)), ...steady(T(4), T(19, 59))]

let open = []
beforeEach(() => { vi.useFakeTimers(); memClear() })
afterEach(() => { for (const s of open.splice(0)) s.dispose(); vi.useRealTimers() })

/**
 * The server's answer at `at` (unix s). This name's minute is in its store `own` s after it ended, the market's `market` s after it; it
 * proves no more than the market's, nor more than 30 s before its clock where the name has no row. Every row it sends is sealed.
 */
function answer(trades, tf, at, since, { own, market }) {
  const stored = Math.floor((at - own) / 60) * 60
  const bars = rowsOf(trades, tf, { upto: stored }).filter((b) => endOf(b.t, tf) <= stored)
  const end = bars.length ? endOf(bars.at(-1).t, tf) : -Infinity
  const proven = Math.min(Math.floor((at - market) / 60) * 60, Math.max(end, Math.floor(at) - 30))
  const verified = proven >= bucketStartUnix(Math.floor(at), Number(tf), { grid: 'session' })
  return {
    ticker: 'QQ', tf, bars: bars.filter((b) => !(b.t <= since)), contract: 1, grid: tf === '60' ? 'rth-tv' : 'eth-clock', session: tf === '60' ? 'rth' : 'eth',
    cache_key: `b1:QQ:${tf}:${tf === '60' ? 'rth-tv' : 'eth-clock'}`, series_rev: Math.round(at * 1000), history_rev: 1,
    verified_through: proven, complete_through: bars.length ? end : null, tail_status: verified ? 'verified' : 'unverified', ...(verified ? {} : { retry_after: 4 }), developing: null,
  }
}

/** An open chart on QQ from `start` on (unix s): its requests, and what it holds. */
function chart(trades, tf, start, { own = 14, market = 14, session = 'rth' } = {}) {
  vi.setSystemTime(start * 1000)
  const asked = [], stream = fakeStream(), key = keyOf({ sym: 'QQ', tf })
  let fails = false
  const request = (url) => new Promise((resolve, reject) => {
    const since = Number(/[?&]since=(\d+)/.exec(url)?.[1] ?? NaN), e = { at: Date.now() / 1000, since, proof: store.peek(key)?.verifiedThrough ?? null }
    asked.push(e)
    if (fails) { setTimeout(() => reject(new Error('503')), 90); return }
    setTimeout(() => { const a = answer(trades, tf, Date.now() / 1000, since, { own, market }); e.rows = a.bars.length; resolve(a) }, 90)
  })
  const store = createBarStore({ request, stream, pushEnabled: () => true, candle: fakeCandle(), prices: fakePrices(), device: null, history: null, io: NO_IO,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  open.push(store)
  store.subscribe(key, () => {}, { session })
  return {
    asked, go: (s) => vi.advanceTimersByTimeAsync(Math.round(s * 1000)),
    fail: (v) => { fails = v },
    /** The stream's candle at `t`: the one that runs now, or its final. */
    live: (t, final = false) => stream.emit('QQ', tf, { sym: 'QQ', tf, rev: Date.now(), final, t_s: t, bar: { t: t * 1000, o: 10, h: 10.1, l: 9.9, c: 10, v: 100, ...(final ? { final } : {}) } }),
    has: (t) => store.peek(key).bars.some((b) => b.t === t), forming: () => store.peek(key).developing?.t ?? null, gap: () => store.peek(key).liveGapFrom,
  }
}

const CASES = [['1', T(10, 31), 60], ['5', T(10, 35), 300], ['15', T(10, 45), 900], ['30', T(11), 1800], ['60', T(11, 30), 3600]]
const PROOFS = [['nothing of its time proven', 14], ['a part of it proven', 5]]

describe('a chart opened before the server has the candle that just closed', () => {
  it.each(CASES.flatMap(([tf, turn, len]) => PROOFS.map(([what, market]) => [tf, what, turn, len, market])))('A1 %sm, %s: it is there with the next request', async (tf, _what, turn, len, market) => {
    const w = chart(EVERY_MINUTE, tf, turn + 11, { market })
    await w.go(0.25)
    w.live(turn)
    await w.go(0.5)
    expect([w.forming(), w.has(turn - len), w.has(turn - 2 * len)], 'NON-VACUITY: the running candle beside a hole').toEqual([turn, false, true])
    await w.go(4.5)
    expect(w.has(turn - len)).toBe(true)
    expect(w.asked.at(-1).since, 'the request that brought it starts before it').toBeLessThan(turn - len)
    await w.go(55)
    // (where the proof ends right at the missing 1m candle, the live gap is asked for once, a second after the first request: as before)
    const gap = tf === '1' && market === 14
    expect(w.asked.map((a) => Math.round(a.at - turn)), 'B1 the requests come when they came without it').toEqual(gap ? [11, 12, 16, 46] : [11, 15, 45])
    expect(w.asked.slice(1, 3).map((a) => a.rows), 'B1 one row: the missing candle').toEqual(gap ? [0, 1] : [1, 0])
  })

  it('A2 in extended hours', async () => {
    const turn = T(17, 5), w = chart(EVERY_MINUTE, '5', turn + 11, { session: 'eth' })
    await w.go(0.25)
    w.live(turn)
    await w.go(0.5)
    expect([w.forming(), w.has(turn - 300), w.has(turn - 600)], 'NON-VACUITY').toEqual([turn, false, true])
    await w.go(4.5)
    expect(w.has(turn - 300)).toBe(true)
  })

  it('A3 the server fails until the running candle has closed too', async () => {
    const turn = T(10, 31), w = chart(EVERY_MINUTE, '1', turn + 11, { own: 40 })
    await w.go(0.25)
    w.live(turn)
    await w.go(5)
    expect([w.asked.length > 1, w.gap(), w.has(turn - 60)], 'NON-VACUITY: asked again, too early once more, and the gap is settled').toEqual([true, null, false])
    w.fail(true)
    await w.go(44.25)                                                                 // (10:32:00.5)
    w.live(turn, true)
    w.live(turn + 60)
    await w.go(3)
    expect([w.forming(), w.has(turn), w.has(turn - 60)], 'NON-VACUITY: the running candle closed behind the hole').toEqual([turn + 60, true, false])
    w.fail(false)
    await w.go(60)
    expect(w.has(turn - 60)).toBe(true)
  })

  it('B2 a name that trades once in ten minutes: no row more, and at the running candle once the proof is there', async () => {
    const trades = [...steady(et(THU, 9, 30), et(THU, 15, 59)), ...steady(T(9, 31, 12), T(10, 21, 12), 10), [T(10, 31, 12), 10.2]]
    const w = chart(trades, '1', T(10, 30, 20), { market: 5 })
    await w.go(52.2)
    w.live(T(10, 31))
    await w.go(83)                                                                    // (10:32:35; the server has 10:31 from 10:32:14 on)
    const after = w.asked.filter((a) => a.at > T(10, 31, 12) && a.rows != null), early = after.filter((a) => a.proof < T(10, 31)), late = after.filter((a) => a.proof >= T(10, 31))
    expect([early.length > 0, late.length > 0], 'NON-VACUITY: requests before the proof is there, and after').toEqual([true, true])
    expect(after.map((a) => a.rows), 'no row but the running candle, once it has closed').toEqual(after.map((a) => (a.at + 0.09 < T(10, 32, 14) ? 0 : 1)))
    for (const a of early) expect(a.since + 1, 'never before the bucket the proof ends in').toBe(Math.floor(a.proof / 60) * 60)
    for (const a of late) expect(a.since + 1).toBe(T(10, 31))
  })
})

describe('C: where the next request starts', () => {
  const D = T(10, 31)
  /** The start after an answer whose rows end with the one at `last`, proven through `proof`, and then the stream's candle at `d` (and its final at `final` before it). */
  function start(proof, { last = T(10, 20), d = D, final = null, rows = true, saved = false, tf = '1' } = {}) {
    const nowMs = (d + 5) * 1000, key = keyOf({ sym: 'QQ', tf }), registry = createRegistry({ ctx: () => ({ nowMs }) }), step = Number(tf) * 60
    vi.setSystemTime(nowMs)
    const id = tf === '60' ? { cache_key: 'b1:QQ:60:rth-tv', grid: 'rth-tv' } : { cache_key: 'b1:QQ:1:eth-clock', grid: 'eth-clock' }
    const bars = (rows ? steady(last - 2 * step, last, step / 60) : []).map(([t, p]) => ({ t, o: p, h: p, l: p, c: p, v: 100 })), end = endOf(last, tf)
    registry.dispatch(key, { type: saved ? ACTION.IDB_HIT : ACTION.REST_FULL, key, payload: { bars, ...id, contract: 1, history_rev: 1, series_rev: 1, verified_through: proof, complete_through: end, ...(saved ? { sealed_spans: [[bars[0].t, end]] } : {}), tail_status: 'unverified' } }, { nowMs })
    const push = (t, fin) => registry.dispatch(key, { type: ACTION.PUSH_BAR, key, event: { sym: 'QQ', tf, final: fin, bar: { t: t * 1000, o: 10, h: 10, l: 10, c: 10, v: 1, final: fin }, rev: nowMs } }, { nowMs, streamLive: true })
    if (final != null) push(final, true)
    push(d, false)
    if (saved) { expect(registry.getSnapshot(key).restSeen, 'NON-VACUITY: not answered').toBe(false); return registry.getSnapshot(key).deltaFrom }
    registry.dispatch(key, { type: ACTION.REST_DELTA, key, payload: { bars: [], since: d - 1, contract: 1, ...id, history_rev: 1, series_rev: 2, verified_through: proof, tail_status: 'unverified' } }, { nowMs })
    const s = registry.getSnapshot(key)
    expect([s.developing?.t, s.liveGapFrom], 'NON-VACUITY: the running candle is held, and the answer settled the gap').toEqual([d, null])
    return s.deltaFrom
  }
  it('C1 at the bucket the proof ends in; at the running candle with the proof there, or with none at all', () => {
    expect(start(T(10, 30, 20)), 'inside the bucket before').toBe(T(10, 30))
    expect(start(T(10, 28, 59)), 'two buckets before').toBe(T(10, 28))
    expect(start(T(10, 21)), 'nothing past its last row').toBe(T(10, 21))
    expect(start(D), 'the proof is there').toBe(D)
    expect(start(T(10, 31, 4))).toBe(D)
    expect(start(null), 'a name the server proves nothing of').toBe(D)
  })
  it('C2 at a row the stream closed, which no answer has confirmed, or at what is missing before it', () => {
    expect(start(T(10, 30, 20), { final: T(10, 25) })).toBe(T(10, 25))
    expect(start(T(10, 30, 20), { final: T(10, 30) })).toBe(T(10, 30))
    expect(start(T(10, 28, 20), { final: T(10, 30) }), 'the bucket the proof ends in is missing').toBe(T(10, 28))
  })
  it('C3 over a night: at the first candle of the new day nobody has vouched for', () => {
    const last = et(THU, 19, 58)
    expect(start(et(THU, 20), { last, d: T(9, 31) })).toBe(T(4))
    expect(start(T(9, 30, 10), { last, d: T(9, 31) })).toBe(T(9, 30))
    expect(start(et(THU, 16), { last: et(THU, 15, 30), d: T(10, 30), tf: '60' }), '1h').toBe(T(9, 30))
  })
  it('C4 as before: a name with no row at all, and yesterday\'s saved copy under a live candle', () => {
    expect(start(T(10, 30, 20), { rows: false })).toBe(D)
    expect(start(et(THU, 16), { last: et(THU, 15, 59), saved: true }), 'from where its proof ends, the evening too (`_gapsUnder`)').toBe(et(THU, 16))
  })
})
