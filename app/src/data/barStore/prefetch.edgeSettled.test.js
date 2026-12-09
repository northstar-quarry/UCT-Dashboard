// ⭐⭐ (2026-11-28, the cloud A/B 46189223283) A TIMEFRAME PRESS ONTO A SETTLED RIGHT EDGE ASKS NOTHING. ACGLN M -> 1m took
// 125-252 ms on both sides, every millisecond of it the timeframe hold (useBarSnapshotBars `_edgeProvisional`) waiting on a
// one-row `since=` delta, on a Saturday. `edgeSettled(key)` answers, from PROOF only, whether any answer could change the
// held edge (the lead's gates):
//   C1-C4 a CLOSED session: the snapshot's own server proof (`verified_through`, not `unverified`) reaches that session's
//         close: the half day's 13:00 (C1), never a proof short of it (C2), no proof at all asks (C3), `unverified` asks (C4)
//   C5    an EXTENDED view's close is 17:00 on the half day: an RTH-close proof does not reach it, a 17:00 one does
//   C6    Monday pre-market: an EXTENDED view is in session (Friday's proof never releases it); a REGULAR view's last closed
//         session is still Friday's, and its proof does
//   C7    the proof travels with the saved copy (persist encodeMeta -> decodeEntry `verified_through`)
//   L1-L4 a RUNNING session: the stream has fed the key without a break since before the rows' first missing bucket (L1);
//         a stream that joined after a gap (L2), one restarted by a reconnect after the bucket opened (L3), or no stream
//         (L4) asks
//   L5    an extended view of 1h+ and a window key are not judged (null)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, closedSessionCloseUnix, provenThroughClose } from './prefetch'
import { keyOf } from './types'
import { encodeMeta, decodeEntry } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

/** Unix s of ET wall time (EDT from 2026-03-08 through 2026-10-31, EST otherwise). */
const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  const off = iso >= '2026-03-08' && iso < '2026-11-01' ? 4 : 5
  return Date.UTC(y, m - 1, d, hh + off, mm, ss) / 1000
}
const bar = (t) => ({ t, o: 10, h: 10.5, l: 9.5, c: 10.25, v: 30 })
/** 1m rows every `step` minutes from `from` to `last` (ET minutes, inclusive) of `iso`. */
const rows = (iso, from, last, step = 3) => {
  const out = []
  for (let m = from; m <= last; m += step) out.push(bar(et(iso, Math.floor(m / 60), m % 60)))
  return out
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function world({ nowSec, ext = false }) {
  vi.setSystemTime(nowSec * 1000)
  const stream = fakeStream()
  const store = createBarStore({
    request: vi.fn(async () => { throw new Error('no network in this rail') }),
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => ext, now: () => Date.now() })
  const key = keyOf({ sym: 'ILQ', tf: '1' })
  const seed = ({ bars, verifiedThrough = null, tailStatus = 'current', developing = null }) => {
    store.registry.dispatch(key, { type: 'rest-full', key, payload: {
      ticker: 'ILQ', tf: '1', bars, contract: 1, grid: 'eth-clock', session: ext ? 'eth' : 'rth', cache_key: 'b1:ILQ:1:eth-clock',
      series_rev: 9000, history_rev: 1, verified_through: verifiedThrough, complete_through: null, tail_status: tailStatus, developing,
    } })
    const s = store.peek(key)
    // (the fixture landed as built: a rail whose seed failed would read "asks" for the wrong reason)
    expect(s.restSeen).toBe(true)
    expect(s.bars.at(-1).t).toBe(bars.at(-1).t)
    return s
  }
  return { pf, store, stream, key, seed, settled: () => pf.edgeSettled(key, { showExtended: ext }) }
}

// the half day 2026-11-27 (13:00 regular close, 17:00 extended), read on the Saturday after
const SAT = et('2026-11-28', 17, 0)
const HALF = rows('2026-11-27', 570, 12 * 60 + 58, 2)          // a thin name: its last print 12:58, the close 13:00
// the proof a Saturday answer carries for a regular view: the live stream's watermark (B9: it reached 20:00 ET)
const WATERMARK = et('2026-11-27', 20, 0)

describe('a closed session: released only on the server proof that reaches its close', () => {
  it('C1 the half day: a proof at the 13:00 close settles a tail that stops at 12:58', () => {
    const w = world({ nowSec: SAT })
    w.seed({ bars: HALF, verifiedThrough: WATERMARK })
    expect(closedSessionCloseUnix(SAT, false)).toBe(et('2026-11-27', 13, 0))
    expect(w.settled()).toBe('closed')
  })
  it('C1b ...at any second of the clock (17:00:37): the close is 13:00:00, never the clock seconds past it', () => {
    const w = world({ nowSec: SAT + 37 })
    w.seed({ bars: HALF, verifiedThrough: WATERMARK })
    expect(closedSessionCloseUnix(SAT + 37, false)).toBe(et('2026-11-27', 13, 0))
    expect(closedSessionCloseUnix(et('2026-11-30', 5, 0, 41), false)).toBe(et('2026-11-27', 13, 0))
    expect(w.settled()).toBe('closed')
  })
  // (review of #4348, F3) every server answer the store applies now records when it landed (reducer `verifiedAt`, C1d), so
  // the copy with NO landing record is a saved one: reloaded through persist (encodeMeta -> decodeEntry -> idb-hit)
  it('C1c the AFTER-CLOSE LAG: a saved copy whose proof is stamped at the close (or 1 s past it) does not settle', () => {
    const reloaded = (vt) => {
      const s = world({ nowSec: SAT }).seed({ bars: HALF, verifiedThrough: vt })
      const w = world({ nowSec: SAT })
      w.store.registry.dispatch(w.key, { type: 'idb-hit', key: w.key, payload: decodeEntry(w.key, { bars: HALF, meta: encodeMeta(s) }) })
      expect(w.store.peek(w.key).verifiedThrough, 'NON-VACUITY: the proof came back').toBe(vt)
      expect(w.store.peek(w.key).verifiedAt, '...with no landing record').toBe(null)
      return w
    }
    for (const vt of [et('2026-11-27', 13, 0), et('2026-11-27', 13, 0, 1), et('2026-11-27', 13, 0, 7)]) {
      expect(reloaded(vt).settled(), `proof at ${vt}`).toBe(null)
    }
    expect(reloaded(et('2026-11-27', 13, 0, 8)).settled()).toBe('closed')
  })
  it('C1d ...with this facade\'s answer record, its LANDING decides: one that landed 1 s after the close never settles, one that landed later does', async () => {
    const close = et('2026-11-27', 13, 0)
    // (the record is ensure's: drive one ask through the facade, its answer landing at `sec`)
    for (const [landed, want] of [[close + 1, null], [close + 60, 'closed']]) {
      vi.setSystemTime(landed * 1000)
      const stream = fakeStream()
      const request = vi.fn(async () => ({ ticker: 'ILQ', tf: '1', bars: HALF, contract: 1, grid: 'eth-clock', session: 'rth',
        cache_key: 'b1:ILQ:1:eth-clock', series_rev: 9000, history_rev: 1, verified_through: close + 1, complete_through: null,
        tail_status: 'current', developing: null }))
      const store = createBarStore({
        request, io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
        stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
      })
      const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false, now: () => Date.now() })
      const key = keyOf({ sym: 'ILQ', tf: '1' })
      pf.prefetch([key], { priority: 'urgent' })
      await vi.advanceTimersByTimeAsync(5)
      expect(request, 'NON-VACUITY: the ask went out').toHaveBeenCalled()
      expect(store.peek(key)?.restSeen).toBe(true)
      vi.setSystemTime(SAT * 1000)
      expect(pf.edgeSettled(key, { showExtended: false }), `answer landed at close+${landed - close} s`).toBe(want)
    }
  })
  it('C2 a proof one second short of the close asks', () => {
    const w = world({ nowSec: SAT })
    w.seed({ bars: HALF, verifiedThrough: et('2026-11-27', 12, 59, 59) })
    expect(w.settled()).toBe(null)
  })
  it('C3 no proof: the press asks, as before (rows alone never settle, even ones that reach the close)', () => {
    const w = world({ nowSec: SAT })
    w.seed({ bars: rows('2026-11-27', 570, 12 * 60 + 59, 1), verifiedThrough: null })
    expect(w.settled()).toBe(null)
  })
  it('C4 a tail the server marked unverified asks, whatever the proof', () => {
    const w = world({ nowSec: SAT })
    w.seed({ bars: HALF, verifiedThrough: et('2026-11-27', 20, 0), tailStatus: 'unverified' })
    expect(w.settled()).toBe(null)
  })
  it('C5 an EXTENDED view: the half day closes at 17:00, so a 13:00 proof asks and a 17:00 one settles', () => {
    const a = world({ nowSec: SAT, ext: true })
    a.seed({ bars: rows('2026-11-27', 240, 16 * 60 + 58, 2), verifiedThrough: et('2026-11-27', 13, 0) })
    expect(a.settled()).toBe(null)
    const b = world({ nowSec: SAT, ext: true })
    b.seed({ bars: rows('2026-11-27', 240, 16 * 60 + 58, 2), verifiedThrough: et('2026-11-27', 17, 0, 10) })
    expect(b.settled()).toBe('closed')
  })
  it('C6 Monday 05:00 ET: the extended view is IN session (Friday\'s proof never releases it); the regular view\'s last session is still Friday', () => {
    const MON = et('2026-11-30', 5, 0)
    const e = world({ nowSec: MON, ext: true })
    e.seed({ bars: rows('2026-11-27', 240, 16 * 60 + 58, 2), verifiedThrough: et('2026-11-27', 17, 0) })
    expect(closedSessionCloseUnix(MON, true)).toBe(null)
    expect(e.settled()).toBe(null)
    const r = world({ nowSec: MON })
    r.seed({ bars: HALF, verifiedThrough: WATERMARK })
    expect(closedSessionCloseUnix(MON, false)).toBe(et('2026-11-27', 13, 0))
    expect(r.settled()).toBe('closed')
    // ...and once Monday's regular session has closed, Friday's proof no longer reaches the last close
    const late = world({ nowSec: et('2026-11-30', 16, 30) })
    late.seed({ bars: [...HALF, ...rows('2026-11-30', 570, 959, 1)], verifiedThrough: et('2026-11-27', 13, 0) })
    expect(late.settled()).toBe(null)
  })
  it('C7 the proof travels with the saved copy: encodeMeta -> decodeEntry carries verified_through', () => {
    const w = world({ nowSec: SAT })
    const s = w.seed({ bars: HALF, verifiedThrough: et('2026-11-27', 13, 0) })
    const back = decodeEntry(w.key, { bars: HALF, meta: encodeMeta(s) })
    expect(back.verified_through).toBe(et('2026-11-27', 13, 0))
    expect(provenThroughClose({ verifiedThrough: back.verified_through, tailStatus: null }, closedSessionCloseUnix(SAT, false))).toBe(true)
  })
})

// a running session: Monday 2026-11-30 10:30:40 ET, the 10:30 bucket forming
const NOW = et('2026-11-30', 10, 30, 40)
const ROLL = et('2026-11-30', 10, 30)
const dev = { t: ROLL, o: 10, h: 10.4, l: 9.9, c: 10.2, v: 5, rev: NOW * 1000 }

describe('a running session: released only on the stream\'s continuity with the stored rows', () => {
  it('L1 rows through 10:29, the stream delivering since 10:20: settled by the stream', () => {
    const w = world({ nowSec: NOW })
    w.seed({ bars: [...HALF, ...rows('2026-11-30', 570, 629, 1)], verifiedThrough: et('2026-11-27', 13, 0), developing: dev })
    w.stream.st.live.set('ILQ:1', et('2026-11-30', 10, 20) * 1000)
    expect(w.settled()).toBe('live')
  })
  it('L2 a GAP: rows end 10:20, the stream joined at 10:25 (its forming bar is current, 10:21-10:24 are missing): asks', () => {
    const w = world({ nowSec: NOW })
    w.seed({ bars: [...HALF, ...rows('2026-11-30', 570, 620, 1)], verifiedThrough: et('2026-11-27', 13, 0), developing: dev })
    w.stream.st.live.set('ILQ:1', et('2026-11-30', 10, 25) * 1000)
    expect(w.settled()).toBe(null)
  })
  it('L3 a RECONNECT inside the forming bucket restarted the stream at 10:30:20: asks', () => {
    const w = world({ nowSec: NOW })
    w.seed({ bars: [...HALF, ...rows('2026-11-30', 570, 629, 1)], verifiedThrough: et('2026-11-27', 13, 0), developing: dev })
    w.stream.st.live.set('ILQ:1', et('2026-11-30', 10, 30, 20) * 1000)
    expect(w.settled()).toBe(null)
  })
  it('L4 no stream for the key (subscribed or not, it is not delivering): asks', () => {
    const w = world({ nowSec: NOW })
    w.seed({ bars: [...HALF, ...rows('2026-11-30', 570, 629, 1)], verifiedThrough: et('2026-11-27', 13, 0), developing: dev })
    expect(w.settled()).toBe(null)
    w.stream.st.live.set('ILQ:1', et('2026-11-30', 10, 20) * 1000)
    w.stream.st.delivering = false
    expect(w.settled()).toBe(null)
  })
  it('L5 an extended view of 1h, and a D key, are not judged', () => {
    const w = world({ nowSec: NOW, ext: true })
    expect(w.pf.edgeSettled(keyOf({ sym: 'ILQ', tf: '60' }), { showExtended: true })).toBe(null)
    expect(w.pf.edgeSettled(keyOf({ sym: 'ILQ', tf: 'D' }))).toBe(null)
  })
})
