// (2026-12-27, reviews of #6607 / #6613) chartDerived.viewRowsOf: the store's rows as the view draws them (sessionBarsOf's rule)
import { describe, it, expect } from 'vitest'
import { viewRowsOf, sessionBarsOf } from './chartDerived'

// 2026-11-10 (EST, UTC-5): 04:00 = 09:00Z, 09:30 = 14:30Z, 16:00 = 21:00Z
const at = (h, m) => Date.UTC(2026, 10, 10, h, m) / 1000
const day = () => { const out = []; for (let t = at(9, 0); t < at(25, 0); t += 300) out.push({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }); return out }
const rth = { intradayLike: true, isIntraday: true, showExtended: false, tf: '5' }
const eth = { ...rth, showExtended: true }

describe('viewRowsOf', () => {
  it('V1 a regular-hours view of a key holding pre- and post-market rows: the first and the count of the rows it draws', () => {
    const rows = day()
    const v = viewRowsOf(rows, rth)
    const drawn = sessionBarsOf(rows, rth)
    expect(rows.length).toBe(192)
    expect(v.n).toBe(drawn.length)
    expect(v.n).toBe(78)
    expect(v.first.t).toBe(drawn[0].t)
    expect(v.first.t).toBe(at(14, 30))
  })
  it('V2 an extended view, or D/W/M: every row', () => {
    const rows = day()
    expect(viewRowsOf(rows, eth)).toEqual({ n: 192, first: rows[0] })
    expect(viewRowsOf(rows, { ...rth, intradayLike: false })).toEqual({ n: 192, first: rows[0] })
  })
  it('V3 none drawn, or no rows: { n: 0, first: null }', () => {
    expect(viewRowsOf(day().slice(0, 60), rth)).toEqual({ n: 0, first: null })
    expect(viewRowsOf([], rth)).toEqual({ n: 0, first: null })
    expect(viewRowsOf(null, rth)).toEqual({ n: 0, first: null })
  })
})
