// @vitest-environment node
// W AND M FROM THEIR OWN PACKS (tfs.DEVICE_WM_FROM_PACKS, 2026-12-02): resample.composeServed, the one door.
// The pack holds the SERVED weekly / monthly rows as of its session; the server's rows from the period holding that
// session onward are the stored daily's derivation (api/services/ffseed.py wm_full_window). So:
//   C1 while no session has begun since the pack's as-of session, the answer is the pack's rows, untouched, no D needed
//   C2 after that, the pack's rows BEFORE the as-of period, then that period onward derived from the D copy
//   C3 any doubt answers null and names the rule (never a W / M the device cannot vouch for)
//   C4 the keys are the server's (the week's Friday, the month's first day)
import { describe, it, expect } from 'vitest'
import { composeServed, periodKeyOf, periodStartOf, sessionBegunSince } from './resample'

const DAY = 86400
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
import { sessionISO } from './sessions'
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
// ET clock (November / December: EST, UTC-5)
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)
const ASOF = '2026-11-18'                                   // a Wednesday

/** Weekday D columns from `first` to `last` (inclusive), values from the row's index. */
function dailyCols(first, last, { whole = true } = {}) {
  const t = []
  for (let x = dayUnix(first); x <= dayUnix(last); x += DAY) { if (sessionISO(iso(x))) t.push(x) }   // sessions only (a holiday has no bar)
  const n = t.length
  const cols = { t: Float64Array.from(t), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) { cols.o[i] = 10 + i; cols.h[i] = 12 + i; cols.l[i] = 9 + i; cols.c[i] = 11 + i; cols.v[i] = 100 + i }
  cols.through = t[n - 1] + DAY
  if (whole) cols.whole = true
  return cols
}
/** A pack copy: `times` (labels), values no daily derivation could give (so a row's origin shows). */
function packCols(times, { asof = ASOF, whole = true, pack = true } = {}) {
  const n = times.length
  const cols = { t: Float64Array.from(times.map(dayUnix)), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) { cols.o[i] = 5000 + i; cols.h[i] = 5002 + i; cols.l[i] = 4999 + i; cols.c[i] = 5001 + i; cols.v[i] = 7e6 + i }
  cols.through = dayUnix(asof) + DAY
  if (whole) cols.whole = true
  if (pack) { cols.pack = true; cols.asof = asof }
  cols.build = '20261119T0130Z'
  return cols
}
const fridays = (last, n) => Array.from({ length: n }, (_, i) => iso(dayUnix(last) - (n - 1 - i) * 7 * DAY))
const W = () => packCols(fridays('2026-11-20', 30))          // ends with the week holding the as-of Wednesday
const M = () => packCols(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'])

describe('C4 the keys', () => {
  it('a week is labelled by its Friday (a Saturday and a Sunday belong to the week before), a month by its first day', () => {
    for (const [d, k] of [['2026-11-16', '2026-11-20'], ['2026-11-18', '2026-11-20'], ['2026-11-20', '2026-11-20'],
      ['2026-11-21', '2026-11-20'], ['2026-11-22', '2026-11-20'], ['2026-11-23', '2026-11-27'], ['2027-01-01', '2027-01-01']]) {
      expect(iso(periodKeyOf(d, 'W')), d).toBe(k)
    }
    expect(iso(periodKeyOf('2026-11-18', 'M'))).toBe('2026-11-01')
    expect(iso(periodStartOf(dayUnix('2026-11-20'), 'W'))).toBe('2026-11-16')
    expect(iso(periodStartOf(dayUnix('2026-11-01'), 'M'))).toBe('2026-11-01')
  })
  it('has a session begun since the as-of session?', () => {
    expect(sessionBegunSince(ASOF, et(ASOF, 18))).toBe(false)             // the as-of evening
    expect(sessionBegunSince(ASOF, et('2026-11-19', 3, 59))).toBe(false)  // Thursday before 04:00 ET
    expect(sessionBegunSince(ASOF, et('2026-11-19', 9, 29))).toBe(false)  // ...and pre-market: the server's daily has no
    expect(sessionBegunSince(ASOF, et('2026-11-19', 9, 30))).toBe(true)   // row dated today before the 09:30 open
    expect(sessionBegunSince('2026-11-20', et('2026-11-22', 12))).toBe(false)   // the weekend after a Friday build
    expect(sessionBegunSince('2026-11-20', et('2026-11-24', 2))).toBe(true)     // Tuesday 02:00: Monday was missed
    expect(sessionBegunSince('2026-11-25', et('2026-11-26', 12))).toBe(false)   // Thanksgiving: no session
  })
})

describe('C1 no session since the as-of session: the pack, untouched', () => {
  for (const [label, now] of [['the as-of evening', et(ASOF, 18)], ['Thursday 03:59 ET', et('2026-11-19', 3, 59)]]) {
    it(`${label}: every row is the pack's, no D copy is needed, the week in progress is the developing bar`, () => {
      const w = W()
      const { cols, why } = composeServed(w, null, 'W', now)
      expect(why).toBe('ok')
      expect([...cols.t]).toEqual([...w.t])
      expect([...cols.c]).toEqual([...w.c])
      expect(cols.through).toBe(w.through)
      expect(cols.whole).toBe(true)
      expect(cols.forming).toBe('W')
      expect(cols.build).toBe(w.build)
    })
  }
  it('a weekend after a Friday build: the week has ended, nothing is forming', () => {
    const w = packCols(fridays('2026-11-20', 30), { asof: '2026-11-20' })
    const { cols, why } = composeServed(w, null, 'W', et('2026-11-21', 12))
    expect(why).toBe('ok')
    expect(cols.forming).toBeUndefined()
  })
})

describe('C2 a session has begun: the as-of period onward comes from the daily', () => {
  it('Thursday mid-session: the same weeks, the last one rebuilt from Monday..Thursday; older rows are the pack\'s', () => {
    const w = W()
    const d = dailyCols('2026-08-03', '2026-11-19')
    const { cols, why } = composeServed(w, d, 'W', et('2026-11-19', 11))
    expect(why).toBe('ok')
    const n = w.t.length, m = d.t.length
    expect([...cols.t]).toEqual([...w.t])
    expect([...cols.c.subarray(0, n - 1)]).toEqual([...w.c.subarray(0, n - 1)])
    expect(cols.o[n - 1]).toBe(d.o[m - 4])                                // Monday's open
    expect(cols.h[n - 1]).toBe(d.h[m - 1])
    expect(cols.l[n - 1]).toBe(d.l[m - 4])
    expect(cols.c[n - 1]).toBe(d.c[m - 1])                                // Thursday's close
    expect(cols.v[n - 1]).toBe(d.v[m - 4] + d.v[m - 3] + d.v[m - 2] + d.v[m - 1])
    expect(cols.through).toBe(d.through)
    expect(cols.forming).toBe('W')
    expect(cols.whole).toBe(true)
  })
  it('the next Monday: the as-of week is completed from the daily and the new week is appended', () => {
    const w = W()
    const d = dailyCols('2026-08-03', '2026-11-23')
    const { cols } = composeServed(w, d, 'W', et('2026-11-23', 11))
    const n = w.t.length, m = d.t.length
    expect(cols.t.length).toBe(n + 1)
    expect(iso(cols.t[n - 1])).toBe('2026-11-20')
    expect(cols.o[n - 1]).toBe(d.o[m - 6])                                // Monday 11-16
    expect(cols.c[n - 1]).toBe(d.c[m - 2])                                // Friday 11-20
    expect(iso(cols.t[n])).toBe('2026-11-27')
    expect(cols.o[n]).toBe(d.o[m - 1])
    expect(cols.c[n - 2]).toBe(w.c[n - 2])                                // the week before: the pack's
    expect(cols.forming).toBe('W')
  })
  it('M, on the first session of the next month: November from every November day, December appended', () => {
    const w = M()
    const d = dailyCols('2026-08-03', '2026-12-01')
    const { cols, why } = composeServed(w, d, 'M', et('2026-12-01', 11))
    expect(why).toBe('ok')
    expect([...cols.t].map(iso)).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])
    expect([...cols.c.subarray(0, 4)]).toEqual([...w.c.subarray(0, 4)])
    const first = [...d.t].findIndex((t) => iso(t) === '2026-11-02'), m = d.t.length
    expect(cols.o[4]).toBe(d.o[first])
    expect(cols.c[4]).toBe(d.c[m - 2])                                    // Monday 11-30
    expect(cols.o[5]).toBe(d.o[m - 1])
    expect(cols.forming).toBe('M')
  })
})

describe('C3 any doubt answers null', () => {
  const NOW = et('2026-11-19', 11)                                        // Thursday mid-session
  const cases = [
    ['no pack copy', () => [null, dailyCols('2026-08-03', '2026-11-19')], 'no-pack'],
    ['a copy that is not a pack\'s (the engine\'s D derivation)', () => [packCols(fridays('2026-11-20', 30), { pack: false }), dailyCols('2026-08-03', '2026-11-19')], 'wm-not-pack'],
    ['a pack copy that is not the whole series', () => [packCols(fridays('2026-11-20', 30), { whole: false }), dailyCols('2026-08-03', '2026-11-19')], 'wm-shallow'],
    ['a pack whose newest row is not the as-of period', () => [packCols(fridays('2026-11-13', 30)), dailyCols('2026-08-03', '2026-11-19')], 'wm-pack-tail'],
    ['no D copy', () => [W(), null], 'no-daily'],
    ['a D copy without today\'s row', () => [W(), dailyCols('2026-08-03', '2026-11-18')], 'wm-period'],
    ['a shallow D copy that starts inside the as-of period', () => [W(), dailyCols('2026-11-17', '2026-11-19', { whole: false })], 'wm-daily-short'],
    ['a D copy that lacks the as-of session itself', () => {
      const d = dailyCols('2026-08-03', '2026-11-19')
      const keep = [...d.t].map((t, i) => (iso(t) === ASOF ? -1 : i)).filter((i) => i >= 0)
      const cut = { through: d.through, whole: true }
      for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) cut[c] = Float64Array.from(keep.map((i) => d[c][i]))
      return [W(), cut]
    }, 'wm-daily-asof'],
  ]
  for (const [label, make, want] of cases) {
    it(`${label}: ${want}`, () => {
      const [w, d] = make()
      const r = composeServed(w, d, 'W', NOW)
      expect(r.cols).toBeNull()
      expect(r.why).toBe(want)
    })
  }
  it('CONTROL: the same clock with a good pack and a good D copy answers', () => {
    expect(composeServed(W(), dailyCols('2026-08-03', '2026-11-19'), 'W', NOW).why).toBe('ok')
  })
  it('a timeframe that is not W or M is never composed', () => {
    expect(composeServed(W(), null, 'D', NOW)).toEqual({ cols: null, why: 'tf' })
  })
})

describe('C5 no hole in the D copy after the as-of session (review of #3718)', () => {
  const without = (d, day) => {
    const keep = [...d.t].map((t, i) => (iso(t) === day ? -1 : i)).filter((i) => i >= 0)
    const out = { through: d.through, whole: d.whole }
    for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) out[c] = Float64Array.from(keep.map((i) => d[c][i]))
    return out
  }
  it('a session missing between the as-of session and today refuses (W and M)', () => {
    const d = dailyCols('2026-08-03', '2026-11-24')                       // through Tuesday of the next week
    const NOW = et('2026-11-24', 11)
    expect(composeServed(W(), d, 'W', NOW).why).toBe('ok')                // CONTROL: the whole copy
    for (const day of ['2026-11-19', '2026-11-20', '2026-11-23']) {
      expect(composeServed(W(), without(d, day), 'W', NOW), day).toEqual({ cols: null, why: 'wm-daily-hole' })
      expect(composeServed(M(), without(d, day), 'M', NOW), day).toEqual({ cols: null, why: 'wm-daily-hole' })
    }
  })
  it('a market holiday is no hole: the Friday after Thanksgiving 2026 composes', () => {
    expect(sessionISO('2026-11-26')).toBe(false)                          // the fixture's calendar knows the holiday
    const d = dailyCols('2026-08-03', '2026-11-27')
    expect([...d.t].map(iso)).not.toContain('2026-11-26')
    const { cols, why } = composeServed(W(), d, 'W', et('2026-11-27', 11))
    expect(why).toBe('ok')
    expect(iso(cols.t[cols.t.length - 1])).toBe('2026-11-27')
  })
})
