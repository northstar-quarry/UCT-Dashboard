// ⛔ (2026-12-11, the market-hours sweep: 45 chart switches saw a closed bucket of today change volume after the first paint,
// some down, NDSN_5 1257 -> 1060 -> 1257 within one switch) A REPLAYED FINAL NEVER REPLACES A SERVER ROW. Synthetic symbols
// and prices only. A final of a bucket that ended REPLAY_LAG_SEC or more before the key's subscription began (liveFeed
// `since`) is the stream's snapshot or re-offer, never the bucket's close.
//   RF1 a replayed final over a REST row of an older closed bucket: refused (the row and its volume stay the server's)
//   RF2 controls: the same final with no `since` (an older client, every frame today) and one whose bucket closed after
//       the subscription began (its own close) replace the REST row exactly as before
//   RF3 a replayed final still fills a row nobody holds, and a row only a local copy holds
//   RF4 ...and a forming bucket's final (the developing bar) is applied as before
//   RF5 what persist saves after RF1 is the REST row (toCacheRows), never the replayed final's volume
//   RF6 the live feed stamps a final with when its subscription began; a forming frame carries nothing
//   RF7 the store's `since` is the server's RAW estimate (serverStampNow), never serverNow's never-backwards hold: on a PC
//       48 s fast, in a page's first seconds the hold runs ~48 s ahead and would read a bucket's own close as a replay
import { describe, it, expect, afterEach, vi } from 'vitest'
import { reduce, initialState, REPLAY_LAG_SEC } from './reducer'
import { toCacheRows } from './persist'
import { createRegistry } from './registry'
import { createLiveFeed } from './liveFeed'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { createBarStore } from './index'
import { noteServerDate, serverNow, serverStampNow, __resetServerClockForTests } from '../../lib/serverClock'

const K = keyOf({ sym: 'RPLY', tf: '5' })
const day = '2026-11-10'
const t = (min) => etUnix(day, min)
const NOW_MIN = 600                                         // 10:00 ET
const ctx = { nowMs: t(NOW_MIN) * 1000, streamLive: true }
const row = (m, v) => ({ t: t(m), o: 10, h: 11, l: 9, c: 10.5, v })
/** a REST answer through 09:55 (09:30 ... 09:55 closed), the 10:00 bucket forming */
function answered() {
  const bars = [570, 575, 580, 585, 590, 595].map((m) => row(m, 1000 + m))
  // (a contract answer whose `complete_through` is null: the live store seals nothing of today until the nightly settle)
  return reduce(initialState(K, ctx), { type: ACTION.REST_FULL, key: K, payload: { bars, developing: row(600, 5), complete_through: null } }, ctx)
}
const final = (m, v, since) => ({ type: ACTION.PUSH_FINAL, key: K, ...(since != null ? { since } : {}),
  event: { sym: 'RPLY', tf: '5', t_s: t(m), bar: { t: t(m) * 1000, o: 10, h: 11, l: 9, c: 10.5, v, final: true }, rev: t(NOW_MIN) * 1000 + 7 } })
const vAt = (s, m) => s.bars.find((b) => b.t === t(m))?.v
const srcAt = (s, m) => s.bars.find((b) => b.t === t(m))?.src

describe('a replayed final never replaces a server row', () => {
  it('RF1 a replayed final over a REST row of an older closed bucket is refused', () => {
    const s0 = answered()
    expect(srcAt(s0, 580)).toBe('rest')
    const since = (t(585) + 60) * 1000                     // subscribed a minute after the 09:40 bucket closed... and later
    const s1 = reduce(s0, final(580, 9999, since + REPLAY_LAG_SEC * 1000), ctx)
    expect(vAt(s1, 580)).toBe(1580)
    expect(srcAt(s1, 580)).toBe('rest')
  })

  it('RF2 controls: no `since`, or a bucket that closed after the subscription began, replace the REST row as before', () => {
    const s0 = answered()
    expect(vAt(reduce(s0, final(580, 9999), ctx), 580)).toBe(9999)
    const before = (t(585) - 10) * 1000                    // subscribed while 09:40 was still forming: this is its close
    expect(vAt(reduce(s0, final(580, 9999, before), ctx), 580)).toBe(9999)
  })

  it('RF3 a replayed final fills a row nobody holds, and replaces a row only a local copy holds', () => {
    const late = (t(NOW_MIN) + 600) * 1000
    // a missing row (09:45 absent from the answer)
    const bars = [570, 575, 580, 590, 595].map((m) => row(m, 1000 + m))
    const sGap = reduce(initialState(K, ctx), { type: ACTION.REST_FULL, key: K, payload: { bars: [...bars, row(600, 5)], complete_through: null } }, ctx)
    expect(vAt(sGap, 585)).toBeUndefined()
    expect(vAt(reduce(sGap, final(585, 4242, late), ctx), 585)).toBe(4242)
    // a local copy only (a saved copy, no server answer)
    const sLocal = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, key: K, payload: { bars: [570, 575, 580, 585].map((m) => row(m, 1)) } }, ctx)
    expect(srcAt(sLocal, 580)).toBe('local')
    expect(vAt(reduce(sLocal, final(580, 777, late), ctx), 580)).toBe(777)
  })

  it('RF4 the forming bucket’s final is applied as before', () => {
    const s0 = answered()
    expect(s0.developing?.t).toBe(t(600))
    // stamped as a replay (the subscription began 50 s after the bucket ended): the server called it forming, so its final
    // closes it, as before
    const late = (t(NOW_MIN) + 300 + 50) * 1000
    const s1 = reduce(s0, final(600, 321, late), { ...ctx, nowMs: late })
    const b = s1.bars.find((x) => x.t === t(600)) ?? s1.developing
    expect(b?.v).toBe(321)
  })

  it('RF5 what persist saves after a refused replay is the REST row', () => {
    const s0 = answered()
    const s1 = reduce(s0, final(580, 9999, (t(NOW_MIN) + 600) * 1000), ctx)
    const saved = toCacheRows(s1)
    expect(saved.find((r) => r.t === t(580))?.v).toBe(1580)
  })

  it('RF6 the live feed stamps a final with when its subscription began', () => {
    const seen = []
    const base = createRegistry({ ctx: () => ({ nowMs: ctx.nowMs }) })
    const registry = new Proxy(base, { get: (o, k) => (k === 'dispatch' ? (key, a, x) => { seen.push(a); return o.dispatch(key, a, x) } : o[k]) })
    const stream = fakeStream()
    const live = createLiveFeed({ registry, pushEnabled: () => true, stream, candle: fakeCandle(), prices: fakePrices(), now: () => 1_700_000_000_000 })
    const off = live.attach(K)
    stream.emit('RPLY', '5', { sym: 'RPLY', tf: '5', bar: { t: t(580) * 1000, o: 1, h: 1, l: 1, c: 1, v: 1, final: true }, rev: 1 })
    stream.emit('RPLY', '5', { sym: 'RPLY', tf: '5', bar: { t: t(600) * 1000, o: 1, h: 1, l: 1, c: 1, v: 1, final: false }, rev: 2 })
    const fin = seen.find((a) => a.type === ACTION.PUSH_FINAL)
    const bar = seen.find((a) => a.type === ACTION.PUSH_BAR)
    expect(fin?.since).toBe(1_700_000_000_000)
    expect(bar && 'since' in bar).toBe(false)
    off?.()
  })

  describe('RF7 the store dates a subscription on the raw server estimate', () => {
    afterEach(() => __resetServerClockForTests())
    it('RF7 `since` is serverStampNow, not the hold serverNow runs ahead on', async () => {
      let wall = 1_795_617_474_400
      let mono = wall
      __resetServerClockForTests({ wall: () => wall, mono: () => mono })
      serverNow()                                                   // the member clock read once: the hold starts here
      for (let i = 0; i < 2; i++) {                                 // a PC 48 s FAST: two samples, the hold not yet ended
        noteServerDate(new Date(wall - 48_000).toUTCString(), { sentAt: mono - 40, receivedAt: mono })
        wall += 300; mono += 300
      }
      const held = serverNow()
      const raw = serverStampNow()
      expect(held - raw, 'NON-VACUITY: the hold runs well ahead of the estimate').toBeGreaterThan(40_000)
      const seen = []
      const base = createRegistry({ ctx: () => ({ nowMs: raw }) })
      const registry = new Proxy(base, { get: (o, k) => (k === 'dispatch' ? (key, a, x) => { seen.push(a); return o.dispatch(key, a, x) } : o[k]) })
      const stream = fakeStream()
      const store = createBarStore({ registry, history: null, device: null, stream, candle: fakeCandle(), prices: fakePrices(),
        pushEnabled: () => true, request: () => new Promise(() => {}), isHidden: () => false, onVisible: () => () => {}, idle: () => {} })
      const off = store.subscribe(K, () => {})
      stream.emit('RPLY', '5', { sym: 'RPLY', tf: '5', bar: { t: t(580) * 1000, o: 1, h: 1, l: 1, c: 1, v: 1, final: true }, rev: 1 })
      // (the key's answer never comes here: a later candle waits ANSWER_FIRST_MS for it, liveFeed `_answerFirst`)
      await vi.waitFor(() => expect(seen.some((a) => a.type === ACTION.PUSH_FINAL), 'NON-VACUITY: the final reached the store').toBe(true), { timeout: 3000 })
      const fin = seen.find((a) => a.type === ACTION.PUSH_FINAL)
      expect(Math.abs(fin.since - raw)).toBeLessThanOrEqual(1_000)
      expect(held - fin.since).toBeGreaterThan(40_000)
      off()
    })
  })
})
