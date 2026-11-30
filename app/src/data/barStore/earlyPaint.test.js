// data/barStore/earlyPaint.js — a saved copy is a first frame only when provably complete (REPEAT-VISIT INSTANT OPEN, step 2).
// The market clock is PINNED in every case (`nowMs` is an argument; Wed 2026-11-18 is a regular session day, EST).
//   EP-a1 closed: sealed rows through the close: allowed;   EP-a2 short of the close: refused
//   EP-a3 closed: a proof stamped 2 s past the close: refused (the lag guard); 9 s past: allowed; `unverified`: refused
//   EP-a4 a weekend: the last close is Friday's
//   EP-b1 session: sealed through the bucket that last closed + the live tail on: allowed
//   EP-b2 session: the same copy with no live tail: refused;  EP-b3 one bucket short: refused
//   EP-b4 session: a proof 5 s past the roll: refused; 9 s past: allowed
//   EP-d  fewer rows than the view shows: refused, unless that is the whole history
//   EP-r  ⛔ A BASIS CHANGE RESETS: a delta naming another history_rev leaves the copy refused (through the real reducer)
//   EP-v  a device copy keeps the ONE device refusal; a server answer is not this rule's
// Review of #3364:
//   F1 a device copy of an EXTENDED (eth-keyed) view at 08:00, 17:30 and 21:00, complete only through the regular close:
//      refused (it lacks the pre/after-hours rows); control: one stamped through the forming bucket paints
//   F2 60m, a copy whose forming row was taken 5 min into the bucket, opened 50 min later, the feed carrying the key but
//      not delivering it yet: refused; control: delivered, or a forming row taken within TAIL_LAG_WINDOW_MS: allowed
//   F3 a custom timeframe view: left out (refused)
import { describe, it, expect } from 'vitest'
import { earlyPaintRefusal, liveTailDelivered, EARLY_PAINT_REFUSAL as R } from './earlyPaint'
import { reduce, initialState } from './reducer'
import { ACTION, keyOf } from './types'

const et = (d, hh, mm, ss = 0) => Date.UTC(2026, 10, d, hh + 5, mm, ss) / 1000   // November 2026, EST
const WED = 18
const SAT = 21
const K5 = keyOf({ sym: 'AAA', tf: '5' })
const px = (t) => ({ o: 10, h: 10.5, l: 9.5, c: 10.2, v: 100 + ((t / 300) % 7) })
/** closed 5m rows starting at `from`, every one ENDING at or before `upto` */
const rows5 = (from, upto) => { const out = []; for (let t = from; t + 300 <= upto; t += 300) out.push({ t, ...px(t) }); return out }
const DAY = (d) => rows5(et(d, 9, 30), et(d, 16, 0))   // 78 regular-session rows

/** A local copy (IndexedDB) of `bars`, with its saved claims, through the real reducer. */
function saved(bars, { completeThrough = null, verifiedThrough = null, tailStatus = undefined, history = 1 } = {}, key = K5) {
  const s = reduce(initialState(key), {
    type: ACTION.IDB_HIT, key,
    payload: { bars, history_rev: history, cache_key: `b1:${key}`, series_rev: 1, complete_through: completeThrough, verified_through: verifiedThrough },
  }, { nowMs: Date.now() })
  return tailStatus ? Object.freeze({ ...s, tailStatus }) : s
}
const ms = (sec) => sec * 1000

describe('(a) the session is closed', () => {
  const bars = [...DAY(17), ...DAY(WED)]
  it('EP-a1 sealed rows through the close: allowed', () => {
    const s = saved(bars, { completeThrough: et(WED, 16, 0) })
    expect(s.restSeen).toBe(false)
    expect(earlyPaintRefusal(s, { nowMs: ms(et(WED, 18, 0)) })).toBeNull()
  })
  it('EP-a2 sealed only through 15:55: refused', () => {
    const s = saved(bars.slice(0, -1), { completeThrough: et(WED, 15, 55) })
    expect(earlyPaintRefusal(s, { nowMs: ms(et(WED, 18, 0)) })).toBe(R.UNPROVEN_CLOSE)
  })
  it('EP-a3 a proof stamped 2 s past the close: refused; 9 s past: allowed; unverified: refused', () => {
    const now = ms(et(WED, 18, 0))
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 16, 0, 2) }), { nowMs: now })).toBe(R.UNPROVEN_CLOSE)
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 16, 0, 9) }), { nowMs: now })).toBeNull()
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 16, 0, 9), tailStatus: 'unverified' }), { nowMs: now })).toBe(R.UNPROVEN_CLOSE)
  })
  it('EP-a4 Saturday: the last close is Friday 16:00', () => {
    const fri = [...DAY(19), ...DAY(20)]
    expect(earlyPaintRefusal(saved(fri, { completeThrough: et(20, 16, 0) }), { nowMs: ms(et(SAT, 12, 0)) })).toBeNull()
    expect(earlyPaintRefusal(saved(fri, { completeThrough: et(19, 16, 0) }), { nowMs: ms(et(SAT, 12, 0)) })).toBe(R.UNPROVEN_CLOSE)
  })
})

describe('(b) the session is running (10:30:20: the 10:30 bucket is forming)', () => {
  const now = ms(et(WED, 10, 30, 20))
  const bars = [...DAY(17), ...rows5(et(WED, 9, 30), et(WED, 10, 30))]
  it('EP-b1 sealed through 10:30 and the live tail applies the forming bar: allowed', () => {
    expect(earlyPaintRefusal(saved(bars, { completeThrough: et(WED, 10, 30) }), { nowMs: now, pushes: true, delivered: true })).toBeNull()
  })
  it('EP-b2 the same copy, nothing to apply the forming bar: refused', () => {
    expect(earlyPaintRefusal(saved(bars, { completeThrough: et(WED, 10, 30) }), { nowMs: now, pushes: false })).toBe(R.NO_LIVE_TAIL)
  })
  it('EP-b3 one bucket short (sealed through 10:25): refused, live tail or not', () => {
    const s = saved(bars.slice(0, -1), { completeThrough: et(WED, 10, 25) })
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true })).toBe(R.UNPROVEN_BUCKET)
  })
  it('EP-b4 a proof 5 s past the roll: refused; 9 s past: allowed', () => {
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 10, 30, 5) }), { nowMs: now, pushes: true })).toBe(R.UNPROVEN_BUCKET)
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 10, 30, 9) }), { nowMs: now, pushes: true, delivered: true })).toBeNull()
  })
})

describe('the view\'s range and the basis', () => {
  it('EP-d fewer rows than the view shows: refused, unless that is the whole history', () => {
    const few = DAY(WED).slice(-40)
    const s = saved(few, { completeThrough: et(WED, 16, 0) })
    const now = ms(et(WED, 18, 0))
    expect(earlyPaintRefusal(s, { nowMs: now })).toBe(R.SHORT_DEPTH)
    expect(earlyPaintRefusal(s, { nowMs: now, historyComplete: true })).toBeNull()
  })
  it('EP-r a delta naming another history_rev resets the basis: the copy is refused from then on', () => {
    const now = ms(et(WED, 18, 0))
    const s0 = saved([...DAY(17), ...DAY(WED)], { completeThrough: et(WED, 16, 0) })
    expect(earlyPaintRefusal(s0, { nowMs: now })).toBeNull()                       // control: proven before the answer
    const s1 = reduce(s0, {
      type: ACTION.REST_DELTA, key: K5,
      payload: { ticker: 'AAA', tf: '5', bars: [], contract: 1, history_rev: 2, series_rev: 2, cache_key: 'b1:AAA:5:eth-clock', complete_through: null },
    }, { nowMs: now })
    expect(s1).not.toBe(s0)
    expect(earlyPaintRefusal(s1, { nowMs: now })).toBe(R.BASIS)
  })
  it('EP-v a server answer is not this rule\'s; a device copy keeps the device refusal', () => {
    const now = ms(et(WED, 10, 30, 20))
    const s = saved([...DAY(17), ...rows5(et(WED, 9, 30), et(WED, 10, 30))], { completeThrough: et(WED, 10, 30) })
    expect(earlyPaintRefusal({ ...s, restSeen: true }, { nowMs: now, pushes: true })).toBe(R.NOT_LOCAL)
    // a device copy stamped through 10:29 (short of the 10:30 roll): the device refusal says no
    expect(earlyPaintRefusal({ ...s, deviceRows: true }, { nowMs: now, pushes: true, deviceThrough: et(WED, 10, 29) })).toBe(R.DEVICE)
    expect(earlyPaintRefusal({ ...s, deviceRows: true }, { nowMs: now, pushes: true, delivered: true, deviceThrough: et(WED, 10, 30, 10) })).toBeNull()
  })
})

const KE = keyOf({ sym: 'AAA', tf: '60', session: 'eth' })
const K60 = keyOf({ sym: 'AAA', tf: '60' })
/** hourly rows starting at `fromHour` ET through `toHour` (exclusive), on days d0..d1 */
const hourly = (d0, d1, fromHour, toHour) => {
  const out = []
  for (let d = d0; d <= d1; d++) for (let h = fromHour; h < toHour; h++) out.push({ t: et(d, h, 0), ...px(et(d, h, 0)) })
  return out
}

describe('review of #3364', () => {
  it('F1 an extended view of a device copy complete only through the regular close: refused at 08:00, 17:30 and 21:00', () => {
    const tue = hourly(3, 17, 4, 16)                                      // through Tue 16:00, extended clock hours
    const dev = (bars) => ({ ...saved(bars, {}, KE), deviceRows: true })
    const o = (nowSec, through) => ({ nowMs: ms(nowSec), extended: true, pushes: true, delivered: true, deviceThrough: through })
    expect(earlyPaintRefusal(dev(tue), o(et(17, 17, 30), et(17, 16, 0)))).toBe(R.UNPROVEN_BUCKET)
    expect(earlyPaintRefusal(dev(tue), o(et(17, 21, 0), et(17, 16, 0)))).toBe(R.UNPROVEN_CLOSE)
    expect(earlyPaintRefusal(dev(tue), o(et(WED, 8, 0), et(17, 16, 0)))).toBe(R.UNPROVEN_BUCKET)
    // control: the same view with the after-hours rows, stamped through the forming 17:00 bucket
    const late = [...tue, { t: et(17, 16, 0), ...px(et(17, 16, 0)) }]
    expect(earlyPaintRefusal(dev(late), o(et(17, 17, 30), et(17, 17, 0, 30)))).toBeNull()
  })

  it('F2 60m: a forming row taken 5 min into the bucket, opened 50 min later, feed not delivering: refused', () => {
    const now = ms(et(WED, 11, 25))
    // regular-session hourly rows (09:30 grid), sealed through 10:30, and the forming 10:30 row as it was at 10:35
    const days = []
    for (let d = 3; d <= 17; d++) for (let h = 0; h < 6; h++) days.push({ t: et(d, 9, 30) + h * 3600, ...px(et(d, 9, 30) + h * 3600) })
    const bars = [...days, { t: et(WED, 9, 30), ...px(et(WED, 9, 30)) }, { t: et(WED, 10, 30), ...px(et(WED, 10, 30)) }]
    const s = saved(bars, { completeThrough: et(WED, 10, 30) }, K60)
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true, delivered: false, formingStampMs: ms(et(WED, 10, 35)) })).toBe(R.UNPROVEN_BUCKET)
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true, delivered: true, formingStampMs: ms(et(WED, 10, 35)) })).toBeNull()
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true, delivered: false, formingStampMs: now - 5000 })).toBeNull()
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true, delivered: false, formingStampMs: now - 9000 })).toBe(R.UNPROVEN_BUCKET)
  })

  it('F3 a custom timeframe view is left out', () => {
    const s = saved([...DAY(17), ...DAY(WED)], { completeThrough: et(WED, 16, 0) })
    expect(earlyPaintRefusal(s, { nowMs: ms(et(WED, 18, 0)) })).toBeNull()
    expect(earlyPaintRefusal(s, { nowMs: ms(et(WED, 18, 0)), custom: true })).toBe(R.CUSTOM_TF)
  })
})

describe('review of #3364, F2(i): the live tail DELIVERED the forming bar', () => {
  const now = ms(et(WED, 10, 30, 20))
  const s = saved([...DAY(17), ...rows5(et(WED, 9, 30), et(WED, 10, 30))], { completeThrough: et(WED, 10, 30) })
  it('a merged SEEDED frame of the forming bucket, the feed delivering: delivered', () => {
    expect(liveTailDelivered(s, { delivering: true, frame: { t: et(WED, 10, 30), seeded: true }, nowMs: now })).toBe(true)
  })
  it('the same frame NOT seeded (its seed failed): not delivered, and the copy is refused', () => {
    const frame = { t: et(WED, 10, 30), seeded: false }
    expect(liveTailDelivered(s, { delivering: true, frame, nowMs: now })).toBe(false)
    const delivered = liveTailDelivered(s, { delivering: true, frame, nowMs: now })
    expect(earlyPaintRefusal(s, { nowMs: now, pushes: true, delivered })).toBe(R.UNPROVEN_BUCKET)
  })
  it('no frame merged yet, a frame of an earlier bucket, or the feed not delivering: not delivered', () => {
    expect(liveTailDelivered(s, { delivering: true, frame: null, nowMs: now })).toBe(false)
    expect(liveTailDelivered(s, { delivering: true, frame: { t: et(WED, 10, 25), seeded: true }, nowMs: now })).toBe(false)
    expect(liveTailDelivered(s, { delivering: false, frame: { t: et(WED, 10, 30), seeded: true }, nowMs: now })).toBe(false)
  })
})
