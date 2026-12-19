// app/src/data/barStore/reducer.stagedHoles.test.js
//
// ⛔ (2026-12-18) A SERVER ANSWER NEVER LOSES A BAR THE DEVICE LACKS. A full intraday answer whose history_rev rose as a
// REWRITE, with held rows older than the answer the rise does not cover and a seam that cannot be proven (the answer's
// oldest bar is a pre-market bucket a regular-hours copy never held), is staged on the held frame (_stagedTail). That frame
// took only the answer's rows NEWER than the held newest row: the answer's rows for buckets the held frame LACKS (a hole,
// a pre-market bar) were dropped. Synthetic prices.
//   H1 the held 10:35 hole is filled from the answer (and the pre-market bars between two agreeing shared bars)
//   H2 CONTROL a held row the answer has another value for keeps the held value (never replaced)
//   H3 CONTROL the nearest shared neighbours disagree beyond BASIS_EPS: the hole stays (today's behaviour)
import { describe, it, expect } from 'vitest'
import { reduce, initialState, BASIS_EPS } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const MON = '2026-11-16', TUE = '2026-11-17', WED = '2026-11-18'
const hm = (h, m) => h * 60 + m
const at = (day, m) => etUnix(day, m)
const NOW = (at(WED, hm(16, 30))) * 1000
const ctx = { nowMs: NOW }
const K = keyOf({ sym: 'HOLE', tf: '5' })
const CK = 'b1:HOLE:5:eth-clock'
const px = (t, k = 1) => { const i = (t / 300) % 23; return { o: (100 + i) * k, h: (101.5 + i) * k, l: (99 + i) * k, c: (100.5 + i) * k, v: 100 + i } }
const row = (t, k = 1, over = {}) => ({ t, ...px(t, k), ...over })
const span = (day, from, to) => { const o = []; for (let m = from; m <= to; m += 5) o.push(at(day, m)); return o }
const RTH = (day) => span(day, hm(9, 30), hm(15, 55))
const PRE = (day) => span(day, hm(4, 0), hm(9, 25))
const ENV = { contract: 1, grid: 'eth-clock', session: 'eth', series_rev: 1000, tail_status: 'verified', developing: null, cache_key: CK, adj_basis: 'A' }
const HOLE = at(WED, hm(10, 35))

/** The held copy: Mon..Wed regular hours, history_rev 5, WITHOUT Wednesday's 10:35 bar. */
function held(over = (t) => row(t)) {
  const times = [...RTH(MON), ...RTH(TUE), ...RTH(WED)].filter((t) => t !== HOLE)
  const s = reduce(initialState(K, ctx), { type: ACTION.REST_FULL, key: K, payload: { ticker: 'HOLE', tf: '5', bars: times.map(over), ...ENV, history_rev: 5 } }, ctx)
  expect(s.bars.some((b) => b.t === HOLE), 'the held hole').toBe(false)
  expect(s.historyRev).toBe(5)
  return s
}
/** The rewrite rise: Tue+Wed extended hours (its oldest bar Tuesday 04:00, a bucket the regular-hours copy never held). */
function rise(over = (t) => row(t)) {
  const times = [...PRE(TUE), ...RTH(TUE), ...PRE(WED), ...RTH(WED)]
  return { type: ACTION.REST_FULL, key: K, neverShrink: true, payload: { ticker: 'HOLE', tf: '5', bars: times.map(over), ...ENV, history_rev: 6 } }
}
const byT = (s, t) => s.bars.find((b) => b.t === t)

describe('a staged rise with an unproven seam keeps the answer\'s bars for buckets the held frame lacks', () => {
  it('H1: the 10:35 bar the held copy lacks is present, with the answer\'s values; the staged frame stays staged', () => {
    const s0 = held()
    const s1 = reduce(s0, rise(), ctx)
    expect(s1.historyRev, 'staged under the old history (the seam is unproven)').toBe(5)
    expect(s1.stagedRise).toBeTruthy()
    const b = byT(s1, HOLE)
    expect(b, 'the server\'s 10:35 bar').toBeTruthy()
    expect(b.c).toBe(px(HOLE).c)
    // Wednesday's pre-market bars lie between two shared bars that agree (Tuesday 15:55, Wednesday 09:30): they land too
    expect(PRE(WED).every((t) => byT(s1, t)), 'Wednesday pre-market').toBe(true)
    // Tuesday's pre-market bars have no shared bar below them (the answer's oldest rows): the hole stays
    expect(PRE(TUE).some((t) => byT(s1, t)), 'no shared neighbour below: nothing added').toBe(false)
    // every held row is still there, untouched, in order
    for (const h of s0.bars) expect(byT(s1, h.t)).toBe(h)
    expect(s1.bars.every((x, i) => i === 0 || s1.bars[i - 1].t < x.t), 'ascending, no duplicate bucket').toBe(true)
    expect(s1.bars.length).toBe(s0.bars.length + 1 + PRE(WED).length)
  })

  it('H2 CONTROL: a held row the answer has ANOTHER value for keeps the held value', () => {
    const DIFF = at(WED, hm(13, 0))
    const s0 = held()
    const heldRow = byT(s0, DIFF)
    // 0.2% off (within BASIS_EPS, so the neighbour proof still holds), on one bar the held frame HAS
    const s1 = reduce(s0, rise((t) => row(t, t === DIFF ? 1.002 : 1)), ctx)
    expect(byT(s1, DIFF)).toBe(heldRow)
    expect(byT(s1, DIFF).c).toBe(px(DIFF).c)
    expect(byT(s1, HOLE), 'NON-VACUITY: the hole was filled on the same read').toBeTruthy()
  })

  it('H3 CONTROL: the nearest shared neighbours disagree beyond BASIS_EPS: the hole stays', () => {
    const NEXT = at(WED, hm(10, 40))
    const s0 = held()
    const k = 1 + 4 * BASIS_EPS
    const s1 = reduce(s0, rise((t) => row(t, t === NEXT ? k : 1)), ctx)
    expect(byT(s1, HOLE), 'a hole between disagreeing neighbours').toBeFalsy()
    expect(byT(s1, NEXT)).toBe(byT(s0, NEXT))                        // the held 10:40 row stays itself
    // CONTROL of the control: the bars between OTHER, agreeing neighbours still land (Wednesday pre-market)
    expect(PRE(WED).every((t) => byT(s1, t))).toBe(true)
  })
})
