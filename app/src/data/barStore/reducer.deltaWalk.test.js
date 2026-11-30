// ⚡ (2026-11-30, noon profiles of run 46466791058: reducer.js `_deltaFromHeld` 0.9 s of CPU a minute on ONE live chart)
// A DEVELOPING-BAR TICK DOES NOT WALK THE ROWS. Every action ends in `finalize`, which computes where the next `since=`
// delta starts: the first row after the newest SEALED one. On a copy whose newest rows are not sealed (here: an answer
// that seals nothing), that walk visited every row, `_inSpans` per row, on every tick.
//   W1 100 in-bucket ticks visit no row (the answer is kept per rows array), and deltaFrom is the same as a fresh walk;
//   W2 a change of rows (a roll seals the forming bar into a new array) walks again, and the answer moves with it.
import { describe, it, expect } from 'vitest'
import { reduce, initialState, _deltaWalkStats } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-24'
const NOW = etUnix(DAY, 13 * 60 + 5) * 1000 + 20_000
const key = keyOf({ sym: 'GPX', tf: '1' })
const devT = etUnix(DAY, 13 * 60 + 5)
const ctx = { nowMs: NOW, streamLive: true }
const push = (s, t, c, v, rev) => reduce(s, { type: 'push-bar', key, event: { sym: 'GPX', bar: { t: t * 1000, o: 10, h: Math.max(10, c), l: Math.min(10, c), c, v }, rev } }, ctx)

function loaded() {
  const rows = []
  for (let m = 9 * 60 + 30; m < 13 * 60 + 5; m++) rows.push({ t: etUnix(DAY, m), o: 10, h: 10.5, l: 9.8, c: 10, v: 9 })
  // a contract answer that seals nothing (complete_through null): every held row is unsealed
  let s = reduce(initialState(key, ctx), { type: 'rest-full', key, payload: { bars: rows, complete_through: null } }, ctx)
  s = push(s, devT, 10, 1, NOW)
  return s
}

describe('the delta start is not re-walked on a tick', () => {
  it('W1 100 in-bucket ticks walk no row; deltaFrom unchanged and equal to a fresh walk', () => {
    let s = loaded()
    expect(s.bars.length).toBeGreaterThan(200)
    expect(s.deltaFrom, 'non-vacuity: nothing is sealed, so the delta starts at the oldest row').toBe(s.bars[0].t)
    const d0 = s.deltaFrom
    const before = _deltaWalkStats.rows
    for (let i = 1; i <= 100; i++) s = push(s, devT, 10 + i / 200, 1 + i, NOW + i)
    expect(_deltaWalkStats.rows - before, 'rows visited by 100 ticks').toBe(0)
    expect(s.deltaFrom).toBe(d0)
  })

  it('W2 a roll (new rows array) walks again and the answer is the fresh one', () => {
    let s = loaded()
    const before = _deltaWalkStats.rows
    s = push(s, devT + 60, 10.2, 3, NOW + 1000)   // the next minute: the forming bar is sealed into the rows
    expect(_deltaWalkStats.rows - before, 'the new rows were walked').toBeGreaterThan(0)
    expect(s.deltaFrom).toBe(s.bars[0].t)
  })
})
