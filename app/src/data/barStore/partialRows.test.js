// While web restarts a coin's newest candles come from a server that saw only part of them (partialRows.js, 2026-12-26).
import { describe, it, expect } from 'vitest'
import { joinPartial } from './partialRows'

const H = (t, o, h, l, c, v) => ({ t, o, h, l, c, v })
const D = '2026-12-26'
const day = Date.UTC(2026, 11, 26) / 1000

describe('joinPartial', () => {
  it('a candle the page watched keeps its open and range, and takes the new price', () => {
    const got = joinPartial({ bars: [H(60, 1, 2, 0.5, 1.5, 10), H(120, 10, 14, 8, 12, 50)] },
      { bars: [H(60, 1, 2, 0.6, 1.4, 11), H(120, 12, 12.5, 11, 11.5, 3)], partial_from: 120, x: 1 })
    expect(got.bars[0]).toEqual(H(60, 1, 2, 0.6, 1.4, 11))          // whole: the answer's own
    expect(got.bars[1]).toEqual(H(120, 10, 14, 8, 11.5, 50))
    expect(got.x).toBe(1)
  })
  it('a new high or low in the answer is taken', () => {
    expect(joinPartial({ bars: [H(120, 10, 14, 8, 12, 50)] }, { bars: [H(120, 12, 15, 7, 11, 60)], partial_from: 120 }).bars[0])
      .toEqual(H(120, 10, 15, 7, 11, 60))
  })
  it('the candle that was under way when web went down is joined after it closed', () => {
    const got = joinPartial({ bars: [], developing: H(120, 10, 14, 8, 12, 50) },
      { bars: [H(120, 12, 13, 11, 13, 4)], developing: H(180, 13, 13, 13, 13, 0), partial_from: 120 })
    expect(got.bars[0]).toEqual(H(120, 10, 14, 8, 13, 50))
    expect(got.developing).toEqual(H(180, 13, 13, 13, 13, 0))       // never seen before: the answer's own
  })
  it('a day takes only the price, as a row and under way: its range in the answer can be the last 24 hours', () => {
    const r = H(D, 7, 30, 6, 11.2, 9)
    const got = joinPartial({ bars: [], developing: H(day, 10, 11, 9, 10, 5) }, { bars: [r], developing: { ...r, rev: 3 }, partial_from: D })
    expect(got.bars[0]).toEqual({ t: D, o: 10, h: 11.2, l: 9, c: 11.2, v: 9 })
    expect(got.developing).toEqual({ t: D, o: 10, h: 11.2, l: 9, c: 11.2, v: 9, rev: 3 })
  })
  it('a candle the page does not hold, an answer without the mark, and an empty chart are left alone', () => {
    const json = { bars: [H(180, 1, 2, 1, 2, 3)], partial_from: 180 }
    expect(joinPartial({ bars: [H(120, 1, 1, 1, 1, 1)] }, json)).toBe(json)
    expect(joinPartial({ bars: [] }, json)).toBe(json)
    const whole = { bars: json.bars }
    expect(joinPartial({ bars: [H(180, 5, 9, 1, 2, 3)] }, whole)).toBe(whole)
  })
})
