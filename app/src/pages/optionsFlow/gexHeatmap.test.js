import { describe, it, expect } from 'vitest'
import { matrixAbsMax, cellIntensity, formatGexShort, dteLabel, expiryLabel,
         spotRowIndex, NOISE_FLOOR } from './gexHeatmap'

describe('matrixAbsMax', () => {
  it('finds the largest magnitude either sign', () => {
    expect(matrixAbsMax([[1, -9], [4, 2]])).toBe(9)
  })
  it('ignores nulls and junk', () => {
    expect(matrixAbsMax([[null, 3], ['x', NaN, Infinity]])).toBe(3)
  })
  it('is 0 for nothing at all', () => {
    expect(matrixAbsMax([])).toBe(0)
    expect(matrixAbsMax(null)).toBe(0)
    expect(matrixAbsMax([[null, null]])).toBe(0)
  })
})

describe('cellIntensity', () => {
  it('scales against the max and keeps the sign', () => {
    expect(cellIntensity(50, 100)).toBe(0.5)
    expect(cellIntensity(-100, 100)).toBe(-1)
  })
  it('keeps null distinct from zero', () => {
    expect(cellIntensity(null, 100)).toBe(null)
    expect(cellIntensity(0, 100)).toBe(0)
  })
  it('floors noise to zero', () => {
    expect(cellIntensity(100 * NOISE_FLOOR * 0.5, 100)).toBe(0)
  })
  it('clamps beyond the max rather than overflowing the ramp', () => {
    expect(cellIntensity(500, 100)).toBe(1)
    expect(cellIntensity(-500, 100)).toBe(-1)
  })
  it('does not divide by a zero max', () => {
    expect(cellIntensity(5, 0)).toBe(0)
  })
})

describe('formatGexShort', () => {
  // The house terminal ladder: B two decimals, M one, K none, `trim` drops a
  // trailing zero. These are presentationPrimitives' numbers, not ours — the
  // point of the delegation is that a GEX cell reads like every other panel.
  it('abbreviates on the shared terminal ladder', () => {
    expect(formatGexShort(1.24e9)).toBe('1.24B')
    expect(formatGexShort(-3.4e8)).toBe('-340M')
    expect(formatGexShort(5120)).toBe('5K')
    expect(formatGexShort(12)).toBe('12')
  })

  it('handles junk with the shared absent marker', () => {
    expect(formatGexShort(null)).toBe('--')
    expect(formatGexShort(NaN)).toBe('--')
    expect(formatGexShort(Infinity)).toBe('--')
  })

  it('⛔ rolls no ladder of its own — TERM-066', () => {
    // If this file ever reintroduces toFixed or a K/M/B suffix,
    // handRolledFormatters.census.test.js fails; this says why in place.
    const src = formatGexShort.toString()
    expect(src).toContain('formatCompact')
    expect(src).not.toContain('toFixed')
  })
})

describe('labels', () => {
  it('names the front expiry 0DTE', () => {
    expect(dteLabel(0)).toBe('0DTE')
    expect(dteLabel(-1)).toBe('0DTE')
    expect(dteLabel(3)).toBe('3d')
    expect(dteLabel(null)).toBe('')
  })
  it('formats an expiry without a timezone slip', () => {
    // Constructing a Date from "2026-12-28" is UTC midnight, which is Dec 27
    // in ET: the label must not go through Date at all.
    expect(expiryLabel('2026-12-28')).toBe('Dec 28')
    expect(expiryLabel('2027-01-01')).toBe('Jan 1')
  })
  it('passes junk through rather than throwing', () => {
    expect(expiryLabel('nonsense')).toBe('nonsense')
    expect(expiryLabel(null)).toBe('')
    expect(expiryLabel('2026-13-01')).toBe('2026-13-01')
  })
})

describe('spotRowIndex', () => {
  it('finds the nearest strike', () => {
    expect(spotRowIndex([100, 105, 110], 106)).toBe(1)
    expect(spotRowIndex([100, 105, 110], 100)).toBe(0)
  })
  it('is -1 when there is nothing to mark', () => {
    expect(spotRowIndex([], 100)).toBe(-1)
    expect(spotRowIndex([100], 0)).toBe(-1)
    expect(spotRowIndex(null, 100)).toBe(-1)
  })
})
