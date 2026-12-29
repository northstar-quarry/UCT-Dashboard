// @vitest-environment node
// WHAT A DEVICE COPY ENDS ON, IN A FEW NUMBERS (2026-12-29, tailWord.js; barStore/heldVouch.js reads it).
import { describe, it, expect } from 'vitest'
import { tailWordOf } from './tailWord'

const et = (hh, mm, day = 18) => Date.UTC(2026, 10, day, hh + 5, mm) / 1000   // November: EST
const candle = (i) => ({ o: 9.5 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 100 + i })
const cols = (t, over) => ({ t: Float64Array.from(t), ...Object.fromEntries(['o', 'h', 'l', 'c', 'v'].map((k) => [k, Float64Array.from(t, (_, i) => candle(i)[k])])), ...over })
const YESTERDAY = [et(15, 50, 17), et(15, 55, 17)]

describe('tailWordOf', () => {
  it('TW1 the newest closed candle, and the closed candles of the day it is complete in', () => {
    expect(tailWordOf(cols([...YESTERDAY, et(9, 30), et(9, 35), et(10, 0)], { through: et(10, 8) })))
      .toEqual({ through: et(10, 8), last: et(10, 0), candle: candle(4), n: 3, forming: null })
  })
  it('TW2 a candle still forming is said on its own: neither the newest closed one, nor counted', () => {
    expect(tailWordOf(cols([...YESTERDAY, et(9, 30), et(9, 35), et(10, 0)], { through: et(10, 3), forming: 'intraday' })))
      .toEqual({ through: et(10, 3), last: et(9, 35), candle: candle(3), n: 2, forming: et(10, 0) })
    expect(tailWordOf(cols([et(10, 0)], { through: et(10, 3), forming: 'intraday' })), 'its first trade ever')
      .toEqual({ through: et(10, 3), last: null, candle: null, n: 0, forming: et(10, 0) })
  })
  it('TW3 no trade today: yesterday\'s last candle, and none of today', () => {
    expect(tailWordOf(cols(YESTERDAY, { through: et(10, 8) }))).toEqual({ through: et(10, 8), last: et(15, 55, 17), candle: candle(1), n: 0, forming: null })
  })
  it('TW4 a pack alone is complete to the end of its last day (19:00 or 20:00 ET): that day is the one counted', () => {
    expect(tailWordOf(cols(YESTERDAY, { through: Date.UTC(2026, 10, 18) / 1000 })).n).toBe(2)
    expect(tailWordOf(cols([et(15, 55, 16), ...YESTERDAY], { through: et(20, 0, 17) })).n).toBe(2)
  })
  it('TW5 no copy, no rows, or a copy that does not say how far it is complete: no word', () => {
    for (const c of [null, undefined, cols([], { through: et(10, 8) }), cols(YESTERDAY, {}), cols(YESTERDAY, { through: null })]) expect(tailWordOf(c)).toBe(null)
  })
})
