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
import { describe, it, expect } from 'vitest'
import { earlyPaintRefusal, EARLY_PAINT_REFUSAL as R } from './earlyPaint'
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
function saved(bars, { completeThrough = null, verifiedThrough = null, tailStatus = undefined, history = 1 } = {}) {
  const s = reduce(initialState(K5), {
    type: ACTION.IDB_HIT, key: K5,
    payload: { bars, history_rev: history, cache_key: 'b1:AAA:5:eth-clock', series_rev: 1, complete_through: completeThrough, verified_through: verifiedThrough },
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
    expect(earlyPaintRefusal(saved(bars, { completeThrough: et(WED, 10, 30) }), { nowMs: now, pushes: true })).toBeNull()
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
    expect(earlyPaintRefusal(saved(bars, { verifiedThrough: et(WED, 10, 30, 9) }), { nowMs: now, pushes: true })).toBeNull()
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
    expect(earlyPaintRefusal({ ...s, deviceRows: true }, { nowMs: now, pushes: true, deviceThrough: et(WED, 10, 30, 10) })).toBeNull()
  })
})
