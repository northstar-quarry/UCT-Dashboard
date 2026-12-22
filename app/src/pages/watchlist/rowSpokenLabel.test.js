import { describe, it, expect } from 'vitest'
import { rowSpokenLabel } from './rowSpokenLabel'

describe('rowSpokenLabel (audit #14: a ticker row read as one element)', () => {
  it('reads symbol, name, price and the signed change in words', () => {
    expect(rowSpokenLabel({ sym: 'NVDA', name: 'NVIDIA', price: 181.2, changePct: 2.3 }))
      .toBe('NVDA, NVIDIA, 181.20, up 2.3 percent')
    expect(rowSpokenLabel({ sym: 'TSLA', name: 'Tesla, Inc.', price: 250, changePct: -1.256 }))
      .toBe('TSLA, Tesla, Inc., 250.00, down 1.26 percent')
    expect(rowSpokenLabel({ sym: 'X', price: 0.01234, changePct: 0 })).toBe('X, 0.01234, unchanged')
    expect(rowSpokenLabel({ sym: 'SMCI', price: 40, changePct: 12.345 })).toBe('SMCI, 40.00, up 12.3 percent')
  })
  it('leaves out what is not known yet (never "0"), and a name that only repeats the symbol', () => {
    expect(rowSpokenLabel({ sym: 'AAPL' })).toBe('AAPL')
    expect(rowSpokenLabel({ sym: 'AAPL', name: 'aapl', price: null, changePct: null })).toBe('AAPL')
    expect(rowSpokenLabel({ sym: 'AAPL', price: 0, changePct: NaN })).toBe('AAPL')
  })
  it('says when the price is delayed (only when there is a price to be delayed)', () => {
    expect(rowSpokenLabel({ sym: 'NVDA', price: 181.2, changePct: 1, stale: true })).toBe('NVDA, 181.20, up 1 percent, price delayed')
    expect(rowSpokenLabel({ sym: 'NVDA', stale: true })).toBe('NVDA')
  })
  it('says flagged, and a group row says it is a group and whether it is open', () => {
    expect(rowSpokenLabel({ sym: 'AMD', price: 150, changePct: 1, flagged: true })).toBe('AMD, 150.00, up 1 percent, flagged')
    expect(rowSpokenLabel({ sym: 'Semiconductors', isGroup: true, expanded: true })).toBe('Semiconductors, group, expanded')
  })
})
