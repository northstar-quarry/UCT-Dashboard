// How many decimals a price needs (lib/priceDecimals.js). Measured 2026-12-07 on the pair chart: PEPEUSD trades at
// 0.0000036 and its price scale, legend and averages all read "0.00".
import { describe, expect, it } from 'vitest'
import { MAX_PRICE_DECIMALS, priceDecimalsFor, readoutIsUp, steadyPriceDecimals } from './priceDecimals'

describe('priceDecimalsFor', () => {
  it('cents from ten dollars up', () => {
    for (const p of [10, 47180.78, 999999, 10.0001]) expect(priceDecimalsFor(p), String(p)).toBe(2)
  })

  it('four decimals from one to ten dollars', () => {
    for (const p of [1, 2.1436, 9.9999]) expect(priceDecimalsFor(p), String(p)).toBe(4)
  })

  it('four significant digits under a dollar', () => {
    expect(priceDecimalsFor(0.9999)).toBe(4)
    expect(priceDecimalsFor(0.1)).toBe(4)
    expect(priceDecimalsFor(0.0999)).toBe(5)
    expect(priceDecimalsFor(0.0481234)).toBe(5)
    expect(priceDecimalsFor(0.01)).toBe(5)
    expect(priceDecimalsFor(0.001)).toBe(6)
    expect(priceDecimalsFor(0.0000036123)).toBe(9)
    // the number a reader sees keeps four meaningful digits
    expect((0.0000036123).toFixed(priceDecimalsFor(0.0000036123))).toBe('0.000003612')
    expect((0.0481234).toFixed(priceDecimalsFor(0.0481234))).toBe('0.04812')
  })

  it('is capped, and a missing or non-positive price is the plain default', () => {
    expect(priceDecimalsFor(1e-20)).toBe(MAX_PRICE_DECIMALS)
    for (const none of [0, -0, null, undefined, NaN, Infinity, 'x']) expect(priceDecimalsFor(none), String(none)).toBe(2)
    expect(priceDecimalsFor(-0.05)).toBe(priceDecimalsFor(0.05))
    expect(priceDecimalsFor('0.05')).toBe(5)
  })
})

// (2026-12-22) production PEPEUSD: down 3.38% by 0.0000001 printed "-0.00", which is not below zero, so it read "+" in green
describe('readoutIsUp: which way a legend says the day went', () => {
  it('the change decides when it prints as more than zero', () => {
    expect(readoutIsUp({ change: '1.25', changePct: '0.40' })).toBe(true)
    expect(readoutIsUp({ change: '-1.25', changePct: '-0.40' })).toBe(false)
    expect(readoutIsUp({ change: '-1.25', changePct: '' })).toBe(false)      // a series with no percent
    expect(readoutIsUp({ change: '-0.0000001352', changePct: '-3.38' })).toBe(false)
  })

  it('a change that prints as zero takes its direction from the percent', () => {
    expect(readoutIsUp({ change: '-0.00', changePct: '-3.38' })).toBe(false)
    expect(readoutIsUp({ change: '0.00', changePct: '3.38' })).toBe(true)
  })

  it('a flat bar reads as it always has: not down, whatever sign rounding left on the zero', () => {
    for (const r of [{ change: '0.00', changePct: '0.00' }, { change: '-0.00', changePct: '-0.00' }, { change: '0.00', changePct: '' }]) {
      expect(readoutIsUp(r), JSON.stringify(r)).toBe(true)
    }
  })
})

describe('steadyPriceDecimals', () => {
  it('the first answer is the rule itself', () => {
    expect(steadyPriceDecimals(47180, null)).toBe(2)
    expect(steadyPriceDecimals(0.05, undefined)).toBe(5)
  })

  it('a coin hovering on a step keeps the decimals it had (no flip on every tick)', () => {
    expect(steadyPriceDecimals(9.99, 2)).toBe(2)       // was above ten, dipped a cent under
    expect(steadyPriceDecimals(10.01, 4)).toBe(4)      // was under ten, a cent over
    expect(steadyPriceDecimals(0.0999, 4)).toBe(4)
    expect(steadyPriceDecimals(0.1001, 5)).toBe(5)
  })

  it('a real move past the step changes them', () => {
    expect(steadyPriceDecimals(9.0, 2)).toBe(4)
    expect(steadyPriceDecimals(11.0, 4)).toBe(2)
    expect(steadyPriceDecimals(0.08, 4)).toBe(5)
    expect(steadyPriceDecimals(0.0000036, 2)).toBe(9)  // a new symbol: nothing near the old answer
  })

  it('a price that is not one keeps what it had', () => {
    expect(steadyPriceDecimals(NaN, 5)).toBe(5)
    expect(steadyPriceDecimals(0, 5)).toBe(5)
  })
})
