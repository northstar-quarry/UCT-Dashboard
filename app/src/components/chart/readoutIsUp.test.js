import { describe, expect, it } from 'vitest'
import { readoutIsUp } from './readoutIsUp'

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
