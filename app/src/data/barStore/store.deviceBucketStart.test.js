// P3-M1 (review of #2554): MID-SESSION, A DEVICE COPY MUST REACH THE START OF ITS TIMEFRAME'S CURRENT BUCKET. A 1m device
// copy never carries a forming row, so in the first ~7-12 s of every minute (until the frame of the minute that just
// closed lands; up to 2 minutes when a frame is late) it simply LACKS the just-closed minute. Nothing caught it: 'stale'
// allowed 120 s, the status one bucket of tolerance, and 'rolling' looked only at rows that exist. Through the real
// store (registry + reducer + persist) and the real prefetch facade, with a device that says how far it is complete:
//   BS1 1m, in the first seconds of a minute, the copy short of the minute that just closed: no door paints it
//   BS2 every intraday timeframe (1 5 15 30 60, the regular-session grid the device serves), at a bucket start: refused
//       while the device is short of the bucket that just ended, painted once it has caught up
//   BS3 the open (09:30): refused until the 09:29 frame lands, then yesterday's whole session paints
//   BS4 a half day: refused at the 12:55 roll; after the 13:00 close the close rule decides, as before
//   BS5 outside the session the rule is unchanged (pre-market, after the close)
// ⭐⭐ (2026-12-15, the live sweep: 12 slow intraday switches right after each minute closed, `pre=stale lag=60-67`) THE ROLL GRACE
// (prefetch deviceLacksOnlyClosedMinute): a copy whose ONLY missing minute is the one that just closed, holding no bar past its
// stamp, paints while the device's minute feed is due to bring it (ROLL_FEED_DUE_MS); the bucket lands at the right edge as
// the forming bar's own update. BS1 / BS2 / BS4 now assert that; their refusals stand past the feed's due time, for a copy
// two minutes short, for a copy holding the just-ended bucket one minute short (a stale closed bar: BS6), and at the open.
//   BS6 a 5m copy that carries the bucket that just ended as its forming bar, one minute short: refused (never a stale bar)
//   BS7 painted, the server's answer changes none of the closed bars the device painted: it adds the minute and the forming bar
//   BS8 the device's rows joined since by a saved copy (the entry no longer the device's): the clock's rule says the same
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, ROLL_FEED_DUE_MS } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = 86400
/** ET wall clock on 2026-11-`d` (EST) → unix s. Wed 18 is a regular day, Fri 27 a half day (13:00 close). */
const et = (d, hh, mm, ss = 0) => Date.UTC(2026, 10, d, hh + 5, mm, ss) / 1000
const px = (t) => { const i = (t / 60) % 37; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
/** The device's `tf` rows of day `d` (regular-session grid: 60m buckets start 09:30, 10:30, ... and the last one ends at
 *  the close): every bucket that starts at or after 09:30 and ENDS at or before `upto` (unix s), closed. */
function rows(d, tf, upto, close = et(d, 16, 0)) {
  const out = []
  for (let t = et(d, 9, 30); t < close && Math.min(t + tf * 60, close) <= upto; t += tf * 60) out.push({ t, ...px(t) })
  return out
}
const yesterday = (tf) => rows(17, tf, et(17, 16, 0))

function fakeDevice(tf, hit) {
  return { peek: vi.fn((s, t) => (s === 'NEWB' && t === String(tf) ? hit : null)), read: vi.fn(async (s, t) => (s === 'NEWB' && t === String(tf) ? hit : null)) }
}
const copy = (r, through, formingT = null) => ({ rows: r, through, savedAt: through * 1000, formingT })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function boot(device) {
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** Every door's answer for (NEWB, tf) at `nowSec`, the device's copy complete through `through`. */
async function doors(tf, nowSec, r, through, formingT = null) {
  vi.setSystemTime(nowSec * 1000)
  const { store, pf } = boot(fakeDevice(tf, copy(r, through, formingT)))
  const peek = pf.peekDisplayable('NEWB', String(tf))
  const verdict = pf.deviceVerdict('NEWB', String(tf), { showExtended: false })
  const o = { v: 'pending' }
  pf.prepareForDisplay('NEWB', String(tf), { showExtended: false }).then((x) => { o.v = x })
  await vi.advanceTimersByTimeAsync(1500)
  const held = store.peek(keyOf({ sym: 'NEWB', tf: String(tf) }))
  store.dispose()
  return { peek, paints: verdict.paints, reason: verdict.reason, prepare: o.v, held: held?.source }
}

describe('P3-M1 mid-session, the device copy must reach the start of its current bucket', () => {
  it('BS1 1m at 10:05:05, the 10:04 minute not yet in (complete through 10:04:00): every door paints it (the roll grace)', async () => {
    const r = [...yesterday(1), ...rows(18, 1, et(18, 10, 4))]
    expect(r.at(-1).t).toBe(et(18, 10, 3))
    const d = await doors(1, et(18, 10, 5, 5), r, et(18, 10, 4))
    expect(d).toMatchObject({ held: 'device', peek: true, paints: true, reason: 'paints', prepare: 'current' })
  })

  it('BS1 ...past the feed\'s due time (the minute still not in), or two minutes short: no door paints it', async () => {
    const r = [...yesterday(1), ...rows(18, 1, et(18, 10, 4))]
    const late = await doors(1, et(18, 10, 5) + ROLL_FEED_DUE_MS / 1000, r, et(18, 10, 4))
    expect(late, 'overdue').toMatchObject({ held: 'device', peek: false, paints: false, reason: 'stale', prepare: 'pending' })
    const two = await doors(1, et(18, 10, 5, 5), [...yesterday(1), ...rows(18, 1, et(18, 10, 3))], et(18, 10, 3))
    expect(two, 'two minutes short').toMatchObject({ peek: false, paints: false, prepare: 'pending' })
  })

  it('BS1 ...once the 10:04 frame has landed (complete through 10:05:00), it paints', async () => {
    const r = [...yesterday(1), ...rows(18, 1, et(18, 10, 5))]
    const d = await doors(1, et(18, 10, 5, 12), r, et(18, 10, 5))
    expect(d).toMatchObject({ peek: true, paints: true, reason: 'paints', prepare: 'current' })
  })

  // the bucket that starts at `start` (ET hh:mm of 2026-11-18) per timeframe: 5 s in, the device has the minutes before
  // the bucket's last one; 12 s in, it has them all
  for (const [tf, hh, mm] of [[1, 11, 41], [5, 11, 45], [15, 11, 45], [30, 12, 0], [60, 11, 30]]) {
    it(`BS2 ${tf}m at the ${hh}:${String(mm).padStart(2, '0')} bucket start: short only the minute that just closed (the ended bucket absent), painted; past the feed's due time refused; caught up, painted`, async () => {
      const start = et(18, hh, mm)
      const short = await doors(tf, start + 5, [...yesterday(tf), ...rows(18, tf, start - 60)], start - 60)
      expect(short, `${tf}m short`).toMatchObject({ peek: true, paints: true, reason: 'paints' })
      const late = await doors(tf, start + ROLL_FEED_DUE_MS / 1000, [...yesterday(tf), ...rows(18, tf, start - 60)], start - 60)
      expect(late, `${tf}m overdue`).toMatchObject({ peek: false, paints: false, reason: 'stale' })
      const whole = await doors(tf, start + 12, [...yesterday(tf), ...rows(18, tf, start)], start)
      expect(whole, `${tf}m whole`).toMatchObject({ peek: true, paints: true, reason: 'paints' })
    })
  }

  it('BS3 the open: refused until the 09:29 frame lands (complete through 09:30:00), then yesterday\'s session paints', async () => {
    for (const tf of [1, 5, 60]) {
      const early = await doors(tf, et(18, 9, 30, 5), yesterday(tf), et(18, 9, 29))
      expect(early, `${tf}m 09:30:05`).toMatchObject({ peek: false, paints: false, reason: 'stale' })
      const landed = await doors(tf, et(18, 9, 30, 10), yesterday(tf), et(18, 9, 30))
      expect(landed, `${tf}m 09:30:10`).toMatchObject({ peek: true, paints: true, reason: 'paints' })
    }
  })

  it('BS4 a half day (Fri 2026-11-27): the 12:55 roll as any other; after the 13:00 close the close rule decides', async () => {
    const half = (tf, upto) => rows(27, tf, upto, et(27, 13, 0))
    const y5 = rows(25, 5, et(25, 16, 0))                             // the session before (Thanksgiving is a holiday)
    const atRoll = await doors(5, et(27, 12, 55, 5), [...y5, ...half(5, et(27, 12, 54))], et(27, 12, 54))
    expect(atRoll, 'the roll grace').toMatchObject({ peek: true, paints: true, reason: 'paints' })
    const late = await doors(5, et(27, 12, 55, 20), [...y5, ...half(5, et(27, 12, 54))], et(27, 12, 54))
    expect(late).toMatchObject({ peek: false, paints: false, reason: 'stale' })
    const shortAtClose = await doors(5, et(27, 13, 0, 5), [...y5, ...half(5, et(27, 12, 59))], et(27, 12, 59))
    expect(shortAtClose).toMatchObject({ paints: false })                // (the close rule: complete through 13:00, it is not)
    const whole = await doors(5, et(27, 13, 0, 12), [...y5, ...half(5, et(27, 13, 0))], et(27, 13, 0))
    expect(whole).toMatchObject({ peek: true, paints: true, reason: 'paints' })
  })

  it('BS5 outside the session the rule is unchanged: pre-market and after the close paint a whole copy', async () => {
    const pre = await doors(5, et(18, 8, 0), yesterday(5), et(18, 8, 0))
    expect(pre).toMatchObject({ peek: true, paints: true, reason: 'paints' })
    const after = await doors(5, et(18, 17, 0), [...yesterday(5), ...rows(18, 5, et(18, 16, 0))], et(18, 16, 0))
    expect(after).toMatchObject({ peek: true, paints: true, reason: 'paints' })
    expect(DAY).toBe(86400)
  })
})

describe('(2026-12-15) the roll grace never paints a stale closed bar, and changes no candle', () => {
  it('BS6 a 5m copy carrying the just-ended 10:00 bucket as its forming bar, one minute short: refused; caught up, painted', async () => {
    const part = { t: et(18, 10, 0), ...px(et(18, 10, 0)) }   // 10:00-10:03 only: the 10:04 minute is not in it
    const r = [...yesterday(5), ...rows(18, 5, et(18, 10, 0)), part]
    const short = await doors(5, et(18, 10, 5, 5), r, et(18, 10, 4), et(18, 10, 0))
    expect(short).toMatchObject({ held: 'device', peek: false, paints: false, reason: 'stale', prepare: 'pending' })
    const whole = await doors(5, et(18, 10, 5, 12), [...yesterday(5), ...rows(18, 5, et(18, 10, 5))], et(18, 10, 5))
    expect(whole, 'CONTROL caught up').toMatchObject({ peek: true, paints: true })
  })

  it('BS7 the answer that lands after the painted copy changes none of its closed bars; it adds the 10:04 minute and the forming bar', async () => {
    const NOW = et(18, 10, 5, 5)
    vi.setSystemTime(NOW * 1000)
    const r = [...yesterday(1), ...rows(18, 1, et(18, 10, 4))]
    let answer = null
    const request = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    const store = createBarStore({
      request, device: fakeDevice(1, copy(r, et(18, 10, 4))), history: null,
      io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
      stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    })
    const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
    expect(pf.peekDisplayable('NEWB', '1'), 'painted at once').toBe(true)
    const key = keyOf({ sym: 'NEWB', tf: '1' })
    const painted = store.peek(key).bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
    expect(painted.at(-1)[0]).toBe(et(18, 10, 3))
    // the server's answer: the same closed minutes, the 10:04 minute and the forming 10:05 one
    pf.askForDisplay('NEWB', '1')
    await vi.advanceTimersByTimeAsync(5)
    expect(answer, 'non-vacuity: the server was asked').not.toBe(null)
    const closed = [...r, { t: et(18, 10, 4), ...px(et(18, 10, 4)) }]
    answer({ ticker: 'NEWB', tf: '1', bars: closed, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NEWB:1:eth-clock', series_rev: NOW, history_rev: 1,
      verified_through: NOW - 2, complete_through: et(18, 10, 5), tail_status: 'verified', developing: { t: et(18, 10, 5), ...px(et(18, 10, 5)), rev: NOW * 1000 } })
    await vi.advanceTimersByTimeAsync(20)
    const after = store.peek(key)
    expect(after.restSeen, 'non-vacuity: the answer landed').toBe(true)
    const byT = new Map(after.bars.map((b) => [b.t, [b.t, b.o, b.h, b.l, b.c, b.v]]))
    const changed = painted.filter((b) => JSON.stringify(byT.get(b[0])) !== JSON.stringify(b))
    expect(changed, 'a closed bar the device painted changed').toEqual([])
    expect(after.bars.filter((b) => b.t > painted.at(-1)[0]).map((b) => b.t)).toEqual([et(18, 10, 4)])
    expect(after.developing?.t).toBe(et(18, 10, 5))
    store.dispose()
  })

  it("BS8 the device's rows joined since by a saved copy (no longer the device's entry): the clock's rule paints it too; past the due time, not", async () => {
    vi.setSystemTime(et(18, 10, 5, 5) * 1000)
    const r = [...yesterday(1), ...rows(18, 1, et(18, 10, 4))]
    const { store, pf } = boot(fakeDevice(1, copy(r, et(18, 10, 4))))
    const key = keyOf({ sym: 'NEWB', tf: '1' })
    pf.peekDisplayable('NEWB', '1')
    await vi.advanceTimersByTimeAsync(5)
    store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { bars: r } })
    const s = store.peek(key)
    expect(s.source, 'NON-VACUITY: the entry is no longer the device copy').toBe('idb')
    expect(s.deviceRows, "NON-VACUITY: its rows are still the device's").toBe(true)
    expect(s.bars.at(-1).t, 'NON-VACUITY: the 10:04 minute is missing').toBe(et(18, 10, 3))
    expect(pf.peekDisplayable('NEWB', '1'), 'one bucket behind by the clock, the device rule passing it').toBe(true)
    vi.setSystemTime(et(18, 10, 5) * 1000 + ROLL_FEED_DUE_MS)
    expect(pf.peekDisplayable('NEWB', '1'), 'CONTROL overdue').toBe(false)
    store.dispose()
  })
})
